// Importação de avaliações já realizadas: envio, processamento, revisão e confirmação.
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import sharp from 'sharp';
import { q, one, tx } from '../db/pool.js';
import { seal, open, sha256 } from '../lib/crypto.js';
import { ah, parse, badRequest, conflict, notFound } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { config } from '../config.js';
import { saveFile, getFile, getPatient, getTemplate, isUuid } from '../services/repo.js';
import { detectImportType, mimeFor } from '../services/importExtract.js';
import { loadImport, enqueueImport, checkDuplicates, importSummary } from '../services/importer.js';
import { docxToPdf, pdfToPngs, officeConvert } from '../services/pdf.js';
import { patientSchema } from './patients.js';
import { addReportToFinal } from './consolidation.js';
import { DEFAULT_STEPS, REPORT_KINDS, fieldByKey, kindLabel } from '../../shared/schema.js';

export const importsRouter = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 20 } });
const KINDS = REPORT_KINDS.map((k) => k.v);
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data no formato AAAA-MM-DD');

async function mustLoad(userId, id) {
  if (!isUuid(id)) throw notFound('Importação');
  const i = await loadImport(userId, id);
  if (!i) throw notFound('Importação');
  return i;
}

importsRouter.get('/', ah(async (req, res) => {
  const rows = (await q(`SELECT * FROM imports WHERE owner_id=$1 AND status<>'descartado' ${req.query.patient_id && isUuid(req.query.patient_id) ? 'AND patient_id=$2' : ''} ORDER BY created_at DESC LIMIT 200`,
    req.query.patient_id && isUuid(req.query.patient_id) ? [req.user.id, req.query.patient_id] : [req.user.id])).rows;
  res.json(rows.map((r) => { const { data, ...rest } = r; return importSummary({ ...rest, ...open(data) }); }));
}));

importsRouter.post('/', upload.array('files', 20), ah(async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw badRequest('Selecione ao menos um arquivo.');
  const patientId = req.body.patient_id && isUuid(req.body.patient_id) ? (await getPatient(req.user.id, req.body.patient_id)).id : null;
  const allowVision = req.body.allowVision === 'true';
  const out = [];
  for (const f of files) {
    const filename = Buffer.from(f.originalname, 'latin1').toString('utf8');
    let t;
    try { t = detectImportType(filename, f.mimetype); } catch (e) { out.push({ filename, error: e.message }); continue; }
    const hash = sha256(f.buffer);
    // O mesmo arquivo enviado de novo enquanto aguarda revisão não gera outra importação.
    const pending = await one(`SELECT * FROM imports WHERE owner_id=$1 AND file_sha256=$2 AND status IN ('processando','revisao') LIMIT 1`, [req.user.id, hash]);
    if (pending) { const { data, ...rest } = pending; out.push({ ...importSummary({ ...rest, ...open(data) }), reused: true }); continue; }
    const saved = await saveFile(req.user.id, { filename, mime: f.mimetype && f.mimetype !== 'application/octet-stream' ? f.mimetype : mimeFor(t), buffer: f.buffer });
    const row = await one(`INSERT INTO imports(owner_id, status, file_id, file_sha256, patient_id, data) VALUES ($1,'processando',$2,$3,$4,$5) RETURNING *`,
      [req.user.id, saved.id, hash, patientId, seal({ filename, size: f.size, allowVision })]);
    await audit(req, 'import.upload', 'import', row.id, { type: t.type });
    enqueueImport(req.user.id, row.id);
    out.push(importSummary({ ...row, filename, size: f.size }));
  }
  res.status(201).json(out);
}));

importsRouter.get('/:id', ah(async (req, res) => {
  const i = await mustLoad(req.user.id, req.params.id);
  const file = i.file_id ? await one('SELECT mime, size FROM files WHERE id=$1 AND owner_id=$2', [i.file_id, req.user.id]) : null;
  res.json({ ...importSummary(i), file_id: i.file_id, mime: file?.mime || null, allowVision: !!i.allowVision, type: i.type || null, pages: i.pages || null,
    ocrConfidence: i.ocrConfidence ?? null, ai_used: !!i.ai_used, lines: i.lines || [], local: i.local || null, matches: i.matches || [],
    proposal: i.proposal || null, duplicates: i.duplicates || [], result: i.result || null });
}));

// Prévia visual do documento original (imagens das páginas).
const previewCache = new Map();
importsRouter.get('/:id/preview', ah(async (req, res) => {
  const i = await mustLoad(req.user.id, req.params.id);
  if (!i.file_id) throw badRequest('O arquivo original não está mais disponível.');
  const key = `${i.id}:${i.file_id}`;
  if (!previewCache.has(key)) {
    const f = await getFile(req.user.id, i.file_id);
    const t = detectImportType(f.filename, f.mime);
    let pages = [];
    if (t.type === 'pdf') pages = await pdfToPngs(f.buffer, { dpi: 80, maxPages: 20 });
    else if (t.type === 'docx') pages = await pdfToPngs(await docxToPdf(f.buffer), { dpi: 80, maxPages: 20 });
    else if (t.type === 'office') pages = await pdfToPngs(await officeConvert(f.buffer, t.ext, 'pdf'), { dpi: 80, maxPages: 20 });
    else if (t.type === 'image') {
      const jpg = await sharp(f.buffer, { failOn: 'none' }).rotate().resize({ width: 1400, height: 1800, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
      pages = [`data:image/jpeg;base64,${jpg.toString('base64')}`];
    }
    if (previewCache.size > 20) previewCache.delete(previewCache.keys().next().value);
    previewCache.set(key, pages);
  }
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ pages: previewCache.get(key) });
}));

importsRouter.post('/:id/reprocess', ah(async (req, res) => {
  const i = await mustLoad(req.user.id, req.params.id);
  if (i.status === 'concluido') throw conflict('Esta importação já foi concluída.');
  if (!i.file_id) throw badRequest('O arquivo original não está mais disponível. Envie novamente.');
  const cur = await one('SELECT data FROM imports WHERE id=$1', [i.id]);
  const data = { ...open(cur.data), allowVision: req.body?.allowVision === true ? true : !!i.allowVision, error: null };
  await q(`UPDATE imports SET status='processando', data=$3, updated_at=now() WHERE id=$1 AND owner_id=$2`, [i.id, req.user.id, seal(data)]);
  enqueueImport(req.user.id, i.id);
  await audit(req, 'import.reprocess', 'import', i.id);
  res.json({ ok: true });
}));

// Reavalia a duplicidade conforme as escolhas da revisão (criança, tipo e data).
importsRouter.post('/:id/check', ah(async (req, res) => {
  const i = await mustLoad(req.user.id, req.params.id);
  const b = parse(z.object({ patient_id: z.string().nullable().optional(), kind: z.string().optional(), assessment_date: z.string().optional() }), req.body);
  const pid = b.patient_id && isUuid(b.patient_id) ? (await getPatient(req.user.id, b.patient_id)).id : null;
  res.json({ duplicates: await checkDuplicates(req.user.id, { id: i.id, file_sha256: i.file_sha256, text_fingerprint: i.text_fingerprint, text: (i.lines || []).join('\n') }, pid, b.kind, b.assessment_date) });
}));

const confirmSchema = z.object({
  patient: z.object({ mode: z.enum(['existing', 'new']), id: z.string().optional(), data: z.any().optional() }),
  kind: z.enum(KINDS),
  assessment_date: dateStr,
  template_id: z.string().nullable().optional(),
  title: z.string().trim().max(200).optional().default(''),
  sections: z.array(z.object({ key: z.string().max(60), title: z.string().max(300), type: z.string().max(30).default('texto'), content: z.string().max(60000).default(''), include: z.boolean().default(true) })).max(80),
  fields: z.array(z.object({ field_key: z.string().max(120), value: z.string().max(30000) })).max(200).default([]),
  instruments: z.array(z.string().max(200)).max(30).default([]),
  approve: z.boolean().default(true),
  force: z.boolean().default(false),
});

importsRouter.post('/:id/confirm', ah(async (req, res) => {
  const i = await mustLoad(req.user.id, req.params.id);
  if (i.status === 'concluido') throw conflict('Esta importação já foi concluída.', { report_id: i.report_id });
  if (i.status !== 'revisao') throw conflict('A importação ainda não está pronta para revisão.');
  const b = parse(confirmSchema, req.body);
  const sections = b.sections.filter((s) => s.include && s.content.trim());
  if (!sections.length) throw badRequest('Inclua ao menos uma seção com conteúdo.');

  let patientId = null;
  let newPatient = null;
  if (b.patient.mode === 'existing') patientId = (await getPatient(req.user.id, b.patient.id)).id;
  else newPatient = parse(patientSchema, b.patient.data || {});
  if (b.template_id) await getTemplate(req.user.id, b.template_id);

  // Duplicidade: só segue com a confirmação explícita da terapeuta.
  if (!b.force) {
    const dups = patientId ? await checkDuplicates(req.user.id, { id: i.id, file_sha256: i.file_sha256, text_fingerprint: i.text_fingerprint, text: (i.lines || []).join('\n') }, patientId, b.kind, b.assessment_date)
      : await checkDuplicates(req.user.id, { id: i.id, file_sha256: i.file_sha256, text_fingerprint: i.text_fingerprint, text: '' }, null, b.kind, b.assessment_date);
    if (dups.length) throw conflict('Possível duplicidade encontrada. Confira os avisos e confirme se deseja importar mesmo assim.', { duplicates: dups });
  }

  const values = {};
  for (const f of b.fields) {
    const def = fieldByKey(f.field_key);
    if (!def || !f.value.trim()) continue;
    if (def.type === 'select' && !def.options.includes(f.value)) continue;
    if (!['text', 'line', 'select'].includes(def.type)) continue;
    values[def.key] = values[def.key] && def.type !== 'select' ? `${values[def.key]}\n\n${f.value}` : f.value;
  }
  if (b.instruments.length) values['instrumentos.lista'] = b.instruments.map((nome) => ({ nome, data: b.assessment_date, respondente: '', resultados: '' }));

  const result = await tx(async (c) => {
    if (newPatient) {
      const p = (await c.query('INSERT INTO patients(owner_id, data, next_reassessment) VALUES ($1,$2,$3) RETURNING id', [req.user.id, seal(newPatient), newPatient.nextReassessment || null])).rows[0];
      patientId = p.id;
    }
    const pdata = open((await c.query('SELECT data FROM patients WHERE id=$1', [patientId])).rows[0].data);
    const docTitle = `${kindLabel(b.kind)} (importada) — ${pdata.name || pdata.identifier}`;
    const pf = (await c.query('INSERT INTO patient_files(owner_id, patient_id, file_id, doc_date, data) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [req.user.id, patientId, i.file_id, b.assessment_date, seal({ filename: i.filename, title: `Original — ${b.title || kindLabel(b.kind)}`, description: 'Documento original da avaliação importada.', import_id: i.id })])).rows[0];
    const content = {
      title: b.title || null,
      sections: sections.map((s) => ({ key: s.key, title: s.title, level: 1, type: ['identificacao', 'texto', 'objetivos', 'assinatura'].includes(s.type) ? s.type : 'texto', content: s.content, ...(s.type === 'assinatura' ? { hidden: true } : {}) })),
      imported: true, edited_at: new Date().toISOString(),
    };
    const data = {
      title: b.title || docTitle, steps: DEFAULT_STEPS[b.kind], values, analysis: null, review: null,
      imported: { import_id: i.id, file_id: i.file_id, patient_file_id: pf.id, filename: i.filename, method: i.method, imported_at: new Date().toISOString(), original_text: (i.lines || []).join('\n') },
    };
    const r = (await c.query(`INSERT INTO reports(owner_id, patient_id, template_id, kind, status, assessment_date, approved_at, approved_by, data, content, content_version)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1) RETURNING id`,
    [req.user.id, patientId, b.template_id || null, b.kind, b.approve ? 'aprovado' : 'rascunho', b.assessment_date, b.approve ? new Date() : null, b.approve ? req.user.id : null, seal(data), seal(content)])).rows[0];
    await c.query('INSERT INTO report_versions(report_id, version_no, reason, content, created_by) VALUES ($1,1,$2,$3,$4)', [r.id, 'Importado do documento original', seal(content), req.user.id]);
    const cur = open((await c.query('SELECT data FROM imports WHERE id=$1', [i.id])).rows[0].data);
    await c.query(`UPDATE imports SET status='concluido', patient_id=$2, report_id=$3, data=$4, updated_at=now() WHERE id=$1`,
      [i.id, patientId, r.id, seal({ ...cur, result: { report_id: r.id, patient_id: patientId, new_patient: !!newPatient, forced: b.force } })]);
    return { report_id: r.id, patient_id: patientId, new_patient: !!newPatient };
  });
  if (result.new_patient) await audit(req, 'patient.create', 'patient', result.patient_id, { via: 'importacao' });
  await audit(req, 'import.confirm', 'import', i.id, { report: result.report_id, forced: b.force, approved: b.approve });
  // Um único relatório final por criança: a avaliação importada passa a ser um dos documentos dele.
  let final = null;
  try { final = await addReportToFinal(req, result.patient_id, result.report_id, { template_id: b.template_id || null, kind: b.kind }); } catch (e) { final = { error: e.message }; }
  res.json({ ...result, final_report_id: final?.report_id || null, final_existing: !!final?.existing, final_reopened: !!final?.reopened });
}));

// Descartar: remove o arquivo enviado (ele não foi anexado a nenhum prontuário).
importsRouter.post('/:id/discard', ah(async (req, res) => {
  const i = await mustLoad(req.user.id, req.params.id);
  if (i.status === 'concluido' && i.report_id) throw conflict('Importação concluída não pode ser descartada; exclua o relatório pelo prontuário, se necessário.');
  await tx(async (c) => {
    await c.query(`UPDATE imports SET status='descartado', file_id=NULL, data=$3, updated_at=now() WHERE id=$1 AND owner_id=$2`, [i.id, req.user.id, seal({ filename: i.filename, size: i.size })]);
    if (i.file_id) await c.query('DELETE FROM files WHERE id=$1 AND owner_id=$2 AND NOT EXISTS (SELECT 1 FROM patient_files WHERE file_id=$1)', [i.file_id, req.user.id]);
  });
  await audit(req, 'import.discard', 'import', i.id);
  res.json({ ok: true });
}));
