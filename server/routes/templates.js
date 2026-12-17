import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { q, one } from '../db/pool.js';
import { seal } from '../lib/crypto.js';
import { ah, parse, badRequest, log } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { config } from '../config.js';
import { getTemplate, mapTemplate, saveFile, getFile } from '../services/repo.js';
import { detectType, parseDocx, parsePdf, captureDocxFormatting } from '../services/templateParser.js';
import { analyzeTemplate } from '../ai/tasks.js';
import { REPORT_KINDS } from '../../shared/schema.js';
import { officeConvert } from '../services/pdf.js';
import { templateFonts, fontStatus, ensureUserFonts } from '../services/fonts.js';
import { pdfPagesAsPng, ocrImages } from '../services/ocr.js';

export const templatesRouter = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024 } });
const KINDS = REPORT_KINDS.map((k) => k.v);

const slug = (s) => String(s || 'secao').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'secao';

export function normalizeStructure(st) {
  const used = new Set();
  st.sections = (st.sections || []).map((s) => {
    let key = slug(s.key || s.title);
    let k = key, i = 2;
    while (used.has(k)) k = `${key}_${i++}`;
    used.add(k);
    return { ...s, key: k, level: s.level === 2 ? 2 : 1, identification_fields: s.identification_fields || [], data_sources: s.data_sources || [] };
  });
  return st;
}

const summary = (t) => {
  const { annotated, blocks, ...rest } = t;
  return { ...rest, sections_count: t.structure?.sections?.length || 0 };
};

async function processTemplate(userId, id) {
  const row = await one('SELECT * FROM templates WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!row) return;
  const t = mapTemplate(row);
  try {
    const structure = normalizeStructure(await analyzeTemplate({ userId, annotatedText: t.annotated, sourceType: t.source_type, kindHint: t.kind }));
    const formatting = t.source_type === 'docx' ? captureDocxFormatting(t.blocks || [], structure) : null;
    const { id: _i, owner_id, kind, status, is_default, file_id, source_type, version, created_at, updated_at, ...data } = t;
    await q(`UPDATE templates SET status='pronto', data=$3, version=version+1, updated_at=now() WHERE id=$1 AND owner_id=$2`,
      [id, userId, seal({ ...data, structure, formatting, error: null, analyzedAt: new Date().toISOString() })]);
  } catch (e) {
    log('error', 'template analysis failed', { id, error: e.message });
    const { id: _i, owner_id, kind, status, is_default, file_id, source_type, version, created_at, updated_at, ...data } = t;
    await q(`UPDATE templates SET status='erro', data=$3, updated_at=now() WHERE id=$1 AND owner_id=$2`, [id, userId, seal({ ...data, error: e.message })]);
  }
}

// Modelos que ficaram "processando" após reinício do servidor são marcados com erro para reprocessamento.
export async function recoverStaleTemplates() {
  await q(`UPDATE templates SET status='erro' WHERE status='processando' AND updated_at < now() - interval '15 minutes'`);
}

templatesRouter.get('/', ah(async (req, res) => {
  const rows = (await q('SELECT * FROM templates WHERE owner_id=$1 ORDER BY kind, created_at DESC', [req.user.id])).rows;
  res.json(rows.map((r) => summary(mapTemplate(r))));
}));

templatesRouter.post('/', upload.single('file'), ah(async (req, res) => {
  if (!req.file) throw badRequest('Selecione o arquivo do modelo (PDF ou Word).');
  let filename = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  // Word antigo (.doc), ODT e RTF: convertidos para .docx (o arquivo convertido vira a base da exportação).
  const oldExt = (filename.toLowerCase().match(/\.(doc|odt|rtf)$/) || [])[1];
  if (oldExt) {
    req.file.buffer = await officeConvert(req.file.buffer, oldExt, 'docx');
    filename = filename.replace(/\.(doc|odt|rtf)$/i, '.docx');
    req.file.mimetype = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  const type = detectType(filename, req.file.mimetype);
  const kind = KINDS.includes(req.body.kind) ? req.body.kind : 'avaliacao_inicial';
  const name = String(req.body.name || filename.replace(/\.(docx|pdf|doc|odt|rtf)$/i, '')).trim().slice(0, 120);
  let parsed;
  if (type === 'docx') parsed = await parseDocx(req.file.buffer);
  else {
    try { parsed = await parsePdf(req.file.buffer); } catch (e) {
      if (!/texto selecion/.test(e.message)) throw e;
      // PDF escaneado: leitura por OCR local (estrutura e estilo são reconhecidos; a formatação visual vem das configurações).
      const pages = await ocrImages(await pdfPagesAsPng(req.file.buffer, { maxPages: 20 }));
      parsed = { annotated: pages.flatMap((p) => p.lines.filter(Boolean).map((l) => `[ocr] ${l}`)).join('\n'), headerFooter: [], fonts: {}, ocr: true };
    }
  }
  if (parsed.annotated.length < 80) throw badRequest('O modelo tem pouco texto para ser analisado. Envie um relatório completo como referência.');
  const f = await saveFile(req.user.id, { filename, mime: req.file.mimetype || (type === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), buffer: req.file.buffer });
  const { n } = await one('SELECT count(*)::int n FROM templates WHERE owner_id=$1 AND kind=$2', [req.user.id, kind]);
  const data = { name, filename, annotated: parsed.annotated, blocks: parsed.blocks || null, headerFooter: parsed.headerFooter, fonts: parsed.fonts, margins: parsed.margins || null, structure: null, formatting: null };
  const row = await one(`INSERT INTO templates(owner_id, kind, status, is_default, file_id, source_type, data) VALUES ($1,$2,'processando',$3,$4,$5,$6) RETURNING *`,
    [req.user.id, kind, n === 0, f.id, type, seal(data)]);
  await audit(req, 'template.create', 'template', row.id, { type });
  processTemplate(req.user.id, row.id);
  res.status(201).json(summary(mapTemplate(row)));
}));

templatesRouter.get('/:id', ah(async (req, res) => {
  const t = await getTemplate(req.user.id, req.params.id);
  const { blocks, ...rest } = t;
  res.json(rest);
}));

templatesRouter.post('/:id/reprocess', ah(async (req, res) => {
  const t = await getTemplate(req.user.id, req.params.id);
  await q(`UPDATE templates SET status='processando', updated_at=now() WHERE id=$1`, [t.id]);
  processTemplate(req.user.id, t.id);
  await audit(req, 'template.reprocess', 'template', t.id);
  res.json({ ok: true });
}));

const sectionSchema = z.object({
  key: z.string().max(60), title: z.string().trim().min(1).max(200), level: z.number().int().min(1).max(2).default(1),
  type: z.enum(['identificacao', 'texto', 'objetivos', 'assinatura']).default('texto'), required: z.boolean().default(true),
  purpose: z.string().max(2000).default(''), expected_content: z.string().max(3000).default(''), depth: z.enum(['breve', 'moderada', 'detalhada']).default('moderada'),
  data_sources: z.array(z.string()).default([]), identification_fields: z.array(z.string().max(120)).default([]), example_excerpt: z.string().max(2000).default(''),
});

templatesRouter.put('/:id', ah(async (req, res) => {
  const t = await getTemplate(req.user.id, req.params.id);
  const body = parse(z.object({
    name: z.string().trim().min(1).max(120).optional(), kind: z.enum(KINDS).optional(), is_default: z.boolean().optional(),
    sections: z.array(sectionSchema).max(60).optional(), document_title: z.string().max(300).optional(),
    style: z.record(z.string(), z.any()).optional(),
  }), req.body);
  const { id, owner_id, kind, status, is_default, file_id, source_type, version, created_at, updated_at, ...data } = t;
  if (body.name) data.name = body.name;
  if (data.structure && (body.sections || body.document_title != null || body.style)) {
    if (body.sections) data.structure.sections = body.sections;
    if (body.document_title != null) data.structure.document_title = body.document_title;
    if (body.style) data.structure.style = { ...data.structure.style, ...body.style };
    data.structure = normalizeStructure(data.structure);
    if (source_type === 'docx') data.formatting = captureDocxFormatting(data.blocks || [], data.structure);
  }
  const newKind = body.kind || kind;
  if (body.is_default) await q('UPDATE templates SET is_default=false WHERE owner_id=$1 AND kind=$2', [req.user.id, newKind]);
  const row = await one(`UPDATE templates SET data=$3, kind=$4, is_default=$5, version=version+1, updated_at=now() WHERE id=$1 AND owner_id=$2 RETURNING *`,
    [t.id, req.user.id, seal(data), newKind, body.is_default ?? is_default]);
  await audit(req, 'template.update', 'template', t.id);
  const { blocks, ...rest } = mapTemplate(row);
  res.json(rest);
}));

templatesRouter.delete('/:id', ah(async (req, res) => {
  const t = await getTemplate(req.user.id, req.params.id);
  await q('DELETE FROM templates WHERE id=$1 AND owner_id=$2', [t.id, req.user.id]);
  if (t.file_id) await q('DELETE FROM files WHERE id=$1 AND owner_id=$2', [t.file_id, req.user.id]);
  await audit(req, 'template.delete', 'template', t.id);
  res.json({ ok: true });
}));

templatesRouter.get('/:id/original', ah(async (req, res) => {
  const t = await getTemplate(req.user.id, req.params.id);
  if (!t.file_id) throw badRequest('Arquivo original indisponível.');
  const f = await getFile(req.user.id, t.file_id);
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
  res.send(f.buffer);
}));

// Fontes usadas no modelo e se o servidor as tem (o PDF é gerado no servidor; o Word usa as fontes do computador).
templatesRouter.get('/:id/fonts', ah(async (req, res) => {
  const t = await getTemplate(req.user.id, req.params.id);
  if (t.source_type !== 'docx' || !t.file_id) return res.json({ source_type: t.source_type, fonts: [] });
  await ensureUserFonts(req.user.id);
  const f = await getFile(req.user.id, t.file_id);
  res.json({ source_type: 'docx', fonts: await fontStatus(await templateFonts(f.buffer)) });
}));
