// Questionários para os responsáveis — área da terapeuta: biblioteca, conferência, envio, acompanhamento, documentos e auditorias.
import express from 'express';
import multer from 'multer';
import JSZip from 'jszip';
import { z } from 'zod';
import { q, one, tx } from '../db/pool.js';
import { seal, open, sha256, randomToken } from '../lib/crypto.js';
import { ah, parse, badRequest, conflict, notFound, AppError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { config } from '../config.js';
import { saveFile, getFile, getPatient, isUuid, patientName } from '../services/repo.js';
import {
  loadVersion, saveVersionData, stripVersion, nextCode, enqueueVersion, auditExtraction, approvalBlockers, versionPageImages,
  summarizeVersion, mapVersion, verifyBlock, squash, VERSION_STATUS,
} from '../services/forms/library.js';
import { generateOutput, loadResponseFull, mapResponse, mapOutput, effectiveAnswers, displayAnswer, answerable, AUDIT_LABEL, latestOutputs } from '../services/forms/output.js';
import { analyzeResponse } from '../services/forms/analysis.js';
import { installPack, officialTemplates, isOfficialTemplate, RECIPIENTS } from '../services/forms/official.js';
import { ANSWER_TYPES, PREFILL } from '../ai/tasks.js';

export const formsRouter = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1 } });
const OFFICIAL_LOCK = 'Este é um documento oficial fixo: a estrutura, as perguntas e os campos não podem ser alterados. Para atualizar, instale um novo pacote de documentos oficiais.';
const LINK_DAYS = 30;

const mustVersion = async (uid, id) => {
  if (!isUuid(id)) throw notFound('Documento');
  const v = await loadVersion(uid, id);
  if (!v) throw notFound('Documento');
  return v;
};

function detectType(filename, buffer) {
  const n = filename.toLowerCase();
  if (n.endsWith('.pdf') && buffer.subarray(0, 5).toString() === '%PDF-') return 'pdf';
  if (n.endsWith('.docx') && buffer[0] === 0x50 && buffer[1] === 0x4b) return 'docx';
  throw badRequest('Envie o documento em PDF preenchível ou Word (.docx) com campos preenchíveis.');
}

// ======================= Documentos oficiais =======================
formsRouter.get('/official', ah(async (req, res) => {
  const ts = await officialTemplates(req.user.id);
  res.json({ recipients: RECIPIENTS, documents: ts.sort((a, b) => (a.d.order || 0) - (b.d.order || 0)).map((t) => ({ template_id: t.id, code: t.code, name: t.d.name, recipient: t.d.recipient, key: t.d.officialKey })) });
}));

formsRouter.post('/official/install', upload.single('file'), ah(async (req, res) => {
  if (!req.file) throw badRequest('Selecione o pacote de documentos oficiais (.zip).');
  const out = await installPack(req.user.id, req.file.buffer);
  await audit(req, 'forms.official_install', 'form_template', null, { documents: out.documents.map((d) => `${d.key}:${d.action}`).join(',') });
  res.status(201).json(out);
}));

// ======================= Biblioteca =======================
formsRouter.get('/library', ah(async (req, res) => {
  const templates = (await q('SELECT * FROM form_templates WHERE owner_id=$1 ORDER BY created_at', [req.user.id])).rows;
  const versions = (await q('SELECT * FROM form_versions WHERE owner_id=$1 ORDER BY version DESC', [req.user.id])).rows.map(mapVersion);
  const usage = Object.fromEntries((await q('SELECT version_id, count(*)::int n FROM form_responses WHERE owner_id=$1 GROUP BY version_id', [req.user.id])).rows.map((r) => [r.version_id, r.n]));
  res.json(templates.map((t) => {
    const vs = versions.filter((v) => v.template_id === t.id);
    const current = vs.find((v) => v.status === 'aprovado') || null;
    return { id: t.id, code: t.code, status: t.status, created_at: t.created_at, ...open(t.data), current: current ? summarizeVersion(current) : null,
      versions: vs.map((v) => ({ ...summarizeVersion(v), uses: usage[v.id] || 0 })) };
  }));
}));

formsRouter.post('/library', upload.single('file'), ah(async (req, res) => {
  if (!req.file) throw badRequest('Selecione o arquivo do documento.');
  const filename = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  const type = detectType(filename, req.file.buffer);
  const name = String(req.body.name || filename.replace(/\.(pdf|docx)$/i, '').replace(/[_]+/g, ' ')).trim().slice(0, 200);
  const description = String(req.body.description || '').slice(0, 2000);
  const templateId = req.body.template_id && isUuid(req.body.template_id) ? req.body.template_id : null;
  const hash = sha256(req.file.buffer);
  const file = await saveFile(req.user.id, { filename, mime: type === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: req.file.buffer });
  const out = await tx(async (c) => {
    let tid = templateId;
    let tname = name;
    if (tid) {
      const t = (await c.query('SELECT * FROM form_templates WHERE id=$1 AND owner_id=$2', [tid, req.user.id])).rows[0];
      if (!t) throw notFound('Documento');
      if (open(t.data).official) throw conflict(OFFICIAL_LOCK);
      tname = open(t.data).name;
    } else {
      const code = await nextCode(req.user.id);
      tid = (await c.query('INSERT INTO form_templates(owner_id, code, data) VALUES ($1,$2,$3) RETURNING id', [req.user.id, code, seal({ name, description })])).rows[0].id;
    }
    const vn = (await c.query('SELECT COALESCE(max(version),0)+1 n FROM form_versions WHERE template_id=$1', [tid])).rows[0].n;
    const v = (await c.query(`INSERT INTO form_versions(owner_id, template_id, version, status, source_type, original_file_id, data) VALUES ($1,$2,$3,'processando',$4,$5,$6) RETURNING id`,
      [req.user.id, tid, vn, type, file.id, seal({ name: tname, filename, sha256: hash, size: req.file.size, uploadedAt: new Date().toISOString() })])).rows[0];
    return { template_id: tid, version_id: v.id, version: vn };
  });
  await audit(req, 'forms.upload', 'form_version', out.version_id, { type });
  enqueueVersion(req.user.id, out.version_id);
  res.status(201).json(out);
}));

formsRouter.patch('/library/:tid', ah(async (req, res) => {
  const b = parse(z.object({ name: z.string().trim().min(1).max(200).optional(), description: z.string().max(2000).optional(), status: z.enum(['ativo', 'arquivado']).optional() }), req.body);
  if (!isUuid(req.params.tid)) throw notFound('Documento');
  const t = await one('SELECT * FROM form_templates WHERE id=$1 AND owner_id=$2', [req.params.tid, req.user.id]);
  if (!t) throw notFound('Documento');
  if (open(t.data).official) throw conflict(OFFICIAL_LOCK);
  const d = { ...open(t.data), ...(b.name ? { name: b.name } : {}), ...(b.description != null ? { description: b.description } : {}) };
  await q('UPDATE form_templates SET data=$3, status=COALESCE($4,status), updated_at=now() WHERE id=$1 AND owner_id=$2', [t.id, req.user.id, seal(d), b.status || null]);
  await audit(req, 'forms.template_update', 'form_template', t.id);
  res.json({ ok: true });
}));

formsRouter.get('/versions/:id', ah(async (req, res) => {
  const v = await mustVersion(req.user.id, req.params.id);
  const uses = (await one('SELECT count(*)::int n FROM form_responses WHERE version_id=$1', [v.id])).n;
  res.json({ ...v, statusLabel: VERSION_STATUS[v.status], audit: v.status === 'processando' || v.status === 'erro' ? v.audit : auditExtraction(v), blockers: v.status === 'conferencia' ? approvalBlockers(v) : [], uses,
    answerTypes: ANSWER_TYPES, prefillOptions: PREFILL });
}));

formsRouter.get('/versions/:id/pages/:n', ah(async (req, res) => {
  const v = await mustVersion(req.user.id, req.params.id);
  if (v.status === 'processando') throw conflict('Documento ainda em processamento.');
  const imgs = await versionPageImages(req.user.id, v);
  const n = Number(req.params.n);
  if (!(n >= 1 && n <= imgs.length)) throw notFound('Página');
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'private, max-age=600');
  res.setHeader('X-Page-Count', String(imgs.length));
  res.send(imgs[n - 1]);
}));

formsRouter.get('/versions/:id/page-count', ah(async (req, res) => {
  const v = await mustVersion(req.user.id, req.params.id);
  res.json({ pages: (await versionPageImages(req.user.id, v)).length });
}));

formsRouter.get('/versions/:id/file/:which', ah(async (req, res) => {
  const v = await mustVersion(req.user.id, req.params.id);
  const fid = req.params.which === 'blank' ? v.blank_file_id : v.original_file_id;
  if (!fid) throw notFound('Arquivo');
  const f = await getFile(req.user.id, fid);
  await audit(req, 'forms.file_download', 'form_version', v.id, { which: req.params.which });
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
  res.send(f.buffer);
}));

const blockSchema = z.object({
  type: z.enum(['secao', 'subtitulo', 'instrucao', 'pergunta', 'observacao', 'texto_terapeuta']),
  text: z.string().max(5000),
  number: z.string().max(20).default(''),
  answer_type: z.enum(ANSWER_TYPES),
  audience: z.enum(['responsavel', 'terapeuta', 'identificacao']),
  binding: z.object({ kind: z.enum(['radio', 'checkboxes', 'checkbox', 'text', 'date_parts', 'text_lines', 'none']), field: z.string().max(300).default(''), fields: z.array(z.object({ name: z.string().max(300), role: z.string().max(20).default(''), chars: z.number().int().min(5).max(400).optional() })).max(12).default([]) }),
  options: z.array(z.object({ value: z.string().max(300), label: z.string().max(500) })).max(40).default([]),
  prefill: z.enum(PREFILL).default(''),
  required: z.boolean().default(false),
  page: z.number().int().min(0).max(200).optional(),
});

async function editable(uid, id) {
  const v = await mustVersion(uid, id);
  if (v.template?.official) throw conflict(OFFICIAL_LOCK);
  if (v.status !== 'conferencia') throw conflict('Só é possível alterar a estrutura durante a conferência. Versões aprovadas são imutáveis: crie uma nova versão para revisar.');
  return v;
}

// A terapeuta corrige/conferiu um bloco. Toda correção é registrada (histórico + aprendizado controlado).
formsRouter.put('/versions/:id/blocks/:bid', ah(async (req, res) => {
  const v = await editable(req.user.id, req.params.id);
  const body = parse(blockSchema, req.body);
  const data = stripVersion(v);
  const i = data.blocks.findIndex((b) => b.id === req.params.bid);
  if (i < 0) throw notFound('Item');
  const before = data.blocks[i];
  const after = { ...before, ...body, page: before.page, verified: true, verifyNote: '', confirmedAt: new Date().toISOString() };
  data.blocks[i] = after;
  data.history = [...(data.history || []), { at: new Date().toISOString(), action: 'bloco_editado', block: before.id, before: pick(before), after: pick(after) }].slice(-500);
  const learn = [];
  if (before.text !== after.text) learn.push({ kind: 'transcricao', field: 'texto', before: before.text.slice(0, 300), after: after.text.slice(0, 300), doc: data.name });
  if (before.audience !== after.audience) learn.push({ kind: 'classificacao', rule: `Em documentos como "${data.name}", itens do tipo "${after.text.slice(0, 80)}" são para: ${after.audience}.` });
  if (before.answer_type !== after.answer_type) learn.push({ kind: 'classificacao', rule: `Em "${data.name}", "${after.text.slice(0, 80)}" usa resposta do tipo ${after.answer_type}.` });
  for (const l of learn) await q('INSERT INTO form_learning(owner_id, kind, data) VALUES ($1,$2,$3)', [req.user.id, l.kind, seal(l)]);
  data.audit = auditExtraction(data);
  await saveVersionData(req.user.id, v.id, data);
  res.json({ block: after, audit: data.audit, blockers: approvalBlockers({ ...v, ...data }) });
}));

const pick = (b) => ({ type: b.type, text: b.text, number: b.number, answer_type: b.answer_type, audience: b.audience, binding: b.binding, options: b.options });

formsRouter.post('/versions/:id/blocks', ah(async (req, res) => {
  const v = await editable(req.user.id, req.params.id);
  const body = parse(blockSchema.extend({ after: z.string().max(20).optional() }), req.body);
  const data = stripVersion(v);
  const nid = `b${Math.max(0, ...data.blocks.map((b) => Number(b.id.slice(1)) || 0)) + 1}`;
  const at = body.after ? data.blocks.findIndex((b) => b.id === body.after) + 1 : data.blocks.length;
  const page = body.page ?? (at > 0 ? data.blocks[at - 1]?.page : 0) ?? 0;
  const { after: _a, ...rest } = body;
  const nb = { id: nid, ...rest, page, verified: true, verifyNote: '', addedByTherapist: true, confirmedAt: new Date().toISOString() };
  data.blocks.splice(Math.max(0, at), 0, nb);
  data.history = [...(data.history || []), { at: new Date().toISOString(), action: 'bloco_incluido', block: nid, after: pick(nb) }].slice(-500);
  data.audit = auditExtraction(data);
  await saveVersionData(req.user.id, v.id, data);
  res.status(201).json({ block: nb, audit: data.audit });
}));

formsRouter.delete('/versions/:id/blocks/:bid', ah(async (req, res) => {
  const v = await editable(req.user.id, req.params.id);
  const data = stripVersion(v);
  const b = data.blocks.find((x) => x.id === req.params.bid);
  if (!b) throw notFound('Item');
  data.blocks = data.blocks.filter((x) => x.id !== b.id);
  data.history = [...(data.history || []), { at: new Date().toISOString(), action: 'bloco_removido', block: b.id, before: pick(b) }].slice(-500);
  data.audit = auditExtraction(data);
  await saveVersionData(req.user.id, v.id, data);
  res.json({ audit: data.audit });
}));

formsRouter.post('/versions/:id/pages/:n/confirm', ah(async (req, res) => {
  const v = await editable(req.user.id, req.params.id);
  const data = stripVersion(v);
  const p = data.pages.find((x) => x.index === Number(req.params.n));
  if (!p) throw notFound('Página');
  const confirmed = req.body?.confirmed !== false;
  if (confirmed) {
    // Conferir a página = a terapeuta confirma que os textos dela batem com o original.
    const unresolved = data.blocks.filter((b) => b.page === p.index && !b.verified && !b.ocr && /não foi encontrado|ilegível/.test(b.verifyNote));
    if (unresolved.length) throw conflict(`Há ${unresolved.length} item(ns) nesta página com texto diferente do original ou ilegível. Corrija-os antes de confirmar.`);
    for (const b of data.blocks) if (b.page === p.index && b.ocr && !b.verified) { b.verified = true; b.verifyNote = ''; b.confirmedAt = new Date().toISOString(); }
  }
  p.confirmed = confirmed;
  p.confirmedAt = confirmed ? new Date().toISOString() : null;
  data.history = [...(data.history || []), { at: new Date().toISOString(), action: confirmed ? 'pagina_conferida' : 'pagina_reaberta', page: p.index }].slice(-500);
  data.audit = auditExtraction(data);
  await saveVersionData(req.user.id, v.id, data);
  res.json({ page: p, audit: data.audit, blockers: approvalBlockers({ ...v, ...data }) });
}));

formsRouter.post('/versions/:id/ignore-field', ah(async (req, res) => {
  const v = await editable(req.user.id, req.params.id);
  const { field, ignored } = parse(z.object({ field: z.string().max(300), ignored: z.boolean() }), req.body);
  const data = stripVersion(v);
  if (!data.inventory.some((f) => f.name === field)) throw notFound('Campo');
  const set = new Set(data.ignoredFields || []);
  if (ignored) set.add(field); else set.delete(field);
  data.ignoredFields = [...set];
  data.audit = auditExtraction(data);
  await saveVersionData(req.user.id, v.id, data);
  res.json({ audit: data.audit });
}));

formsRouter.post('/versions/:id/approve', ah(async (req, res) => {
  const v = await mustVersion(req.user.id, req.params.id);
  const blockers = approvalBlockers(v);
  if (blockers.length) throw conflict('Ainda não é possível aprovar este documento.', { blockers });
  await tx(async (c) => {
    await c.query(`UPDATE form_versions SET status='substituido', updated_at=now() WHERE template_id=$1 AND owner_id=$2 AND status='aprovado'`, [v.template_id, req.user.id]);
    const data = stripVersion(v);
    data.audit = auditExtraction(data);
    data.approval = { at: new Date().toISOString(), counts: { questions: data.audit.questions, forGuardians: data.audit.forGuardians, fields: data.audit.fieldsTotal } };
    await c.query(`UPDATE form_versions SET status='aprovado', approved_at=now(), approved_by=$3, data=$4, updated_at=now() WHERE id=$1 AND owner_id=$2`, [v.id, req.user.id, req.user.id, seal(data)]);
  });
  await audit(req, 'forms.approve', 'form_version', v.id);
  res.json({ ok: true });
}));

formsRouter.post('/versions/:id/reprocess', ah(async (req, res) => {
  const v = await mustVersion(req.user.id, req.params.id);
  if (!['erro', 'conferencia'].includes(v.status)) throw conflict('Esta versão não pode ser reprocessada.');
  const data = stripVersion(v);
  const keep = { name: data.name, filename: data.filename, sha256: data.sha256, size: data.size, uploadedAt: data.uploadedAt };
  await saveVersionData(req.user.id, v.id, keep, 'processando');
  enqueueVersion(req.user.id, v.id);
  res.json({ ok: true });
}));

// Nova versão a partir de uma aprovada (para revisar sem afetar formulários já enviados).
formsRouter.post('/versions/:id/revise', ah(async (req, res) => {
  const v = await mustVersion(req.user.id, req.params.id);
  if (!['aprovado', 'substituido'].includes(v.status)) throw conflict('Só versões aprovadas podem ser revisadas.');
  if (v.template?.official) throw conflict(OFFICIAL_LOCK);
  const data = stripVersion(v);
  data.pages = (data.pages || []).map((p) => ({ ...p, confirmed: false, confirmedAt: null }));
  data.revisedFrom = v.version;
  delete data.approval;
  const row = await one(`INSERT INTO form_versions(owner_id, template_id, version, status, source_type, original_file_id, blank_file_id, data)
     VALUES ($1,$2,(SELECT COALESCE(max(version),0)+1 FROM form_versions WHERE template_id=$2),'conferencia',$3,$4,$5,$6) RETURNING id, version`,
  [req.user.id, v.template_id, v.source_type, v.original_file_id, v.blank_file_id, seal(data)]);
  await audit(req, 'forms.revise', 'form_version', row.id);
  res.status(201).json(row);
}));

formsRouter.delete('/versions/:id', ah(async (req, res) => {
  const v = await mustVersion(req.user.id, req.params.id);
  if (v.status === 'aprovado' || v.status === 'substituido') throw conflict('Versões aprovadas são preservadas para garantir o histórico. Arquive o documento se não quiser mais usá-lo.');
  const used = await one('SELECT 1 FROM form_responses WHERE version_id=$1 LIMIT 1', [v.id]);
  if (used) throw conflict('Esta versão já foi usada e não pode ser excluída.');
  await q('DELETE FROM form_versions WHERE id=$1 AND owner_id=$2', [v.id, req.user.id]);
  const left = await one('SELECT 1 FROM form_versions WHERE template_id=$1 LIMIT 1', [v.template_id]);
  if (!left) await q('DELETE FROM form_templates WHERE id=$1 AND owner_id=$2', [v.template_id, req.user.id]);
  await audit(req, 'forms.version_delete', 'form_version', v.id);
  res.json({ ok: true });
}));

// Documentos disponíveis para seleção (versão aprovada atual de cada documento ativo).
formsRouter.get('/available', ah(async (req, res) => {
  const rows = (await q(`SELECT v.*, t.code, t.data tdata FROM form_versions v JOIN form_templates t ON t.id=v.template_id WHERE v.owner_id=$1 AND v.status='aprovado' AND t.status='ativo' ORDER BY t.code`, [req.user.id])).rows;
  res.json(rows.map((r) => {
    const { tdata, ...rest } = r;
    const v = mapVersion(rest);
    const t = open(tdata);
    const qs = (v.blocks || []).filter(answerable);
    return { version_id: v.id, template_id: v.template_id, code: r.code, name: t.name, description: t.description || '', version: v.version, questions: qs.length, steps: (v.blocks || []).filter((b) => b.type === 'secao').length || 1, source_type: v.source_type,
      official: !!t.official, recipient: t.recipient || 'familia', order: t.order || 99 };
  }).sort((a, b) => (b.official - a.official) || (a.order - b.order) || a.code.localeCompare(b.code)));
}));

// ======================= Envio aos responsáveis =======================
const publicUrl = (req, token) => `${config.publicUrl || `${req.protocol}://${req.get('host')}`}/formulario/${token}`;

function mapRequest(row) {
  const { data, token_hash, ...rest } = row;
  return { ...rest, ...open(data) };
}

formsRouter.get('/patients/:pid/requests', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.pid);
  res.json(await requestsFor(req.user.id, { patientId: p.id }));
}));

async function requestsFor(uid, { patientId = null, limit = 300 } = {}) {
  const reqs = (await q(`SELECT * FROM form_requests WHERE owner_id=$1 ${patientId ? 'AND patient_id=$2' : ''} ORDER BY created_at DESC LIMIT ${limit}`, patientId ? [uid, patientId] : [uid])).rows.map(mapRequest);
  if (!reqs.length) return [];
  const resp = (await q(`SELECT r.id, r.request_id, r.version_id, r.status, r.submitted_at, r.updated_at, r.answers, r.data, v.version, v.data vdata, t.code, t.data tdata
                          FROM form_responses r JOIN form_versions v ON v.id=r.version_id JOIN form_templates t ON t.id=v.template_id WHERE r.owner_id=$1 AND r.request_id = ANY($2)`, [uid, reqs.map((r) => r.id)])).rows;
  const outs = await latestOutputs(uid, resp.map((r) => r.id));
  return reqs.map((r) => ({
    ...r,
    expired: new Date(r.expires_at) < new Date(),
    forms: resp.filter((x) => x.request_id === r.id).map((x) => {
      const v = open(x.vdata);
      const qs = (v.blocks || []).filter(answerable);
      const answers = x.answers ? open(x.answers) : {};
      const d = open(x.data);
      const o = outs.get(x.id);
      return { response_id: x.id, version_id: x.version_id, code: x.code, name: open(x.tdata).name, version: x.version, status: x.status, submitted_at: x.submitted_at, updated_at: x.updated_at,
        questions: qs.length, answered: qs.filter((b) => answers[b.id] != null && answers[b.id] !== '' && !(Array.isArray(answers[b.id]) && !answers[b.id].length)).length,
        issues: (d.analysis?.issues || []).length, openClarifications: (d.clarifications || []).filter((c) => !c.answer).length, edits: Object.keys(d.edits || {}).length,
        output: o ? { id: o.id, seq: o.seq, audit_status: o.audit_status, statusLabel: AUDIT_LABEL[o.audit_status], approved_at: o.approved_at, created_at: o.created_at } : null };
    }),
  }));
}

const createSchema = z.object({
  versionIds: z.array(z.string().uuid()).min(1, 'Selecione ao menos uma avaliação.').max(30),
  respondent: z.object({ name: z.string().max(160).default(''), relation: z.string().max(60).default('') }).default({}),
  recipient: z.enum(['familia', 'escola']).default('familia'),
  days: z.number().int().min(1).max(120).default(LINK_DAYS),
  message: z.string().max(2000).default(''),
});

formsRouter.post('/patients/:pid/requests', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.pid);
  const b = parse(createSchema, req.body);
  const ids = [...new Set(b.versionIds)];
  const ok = (await q(`SELECT v.id FROM form_versions v JOIN form_templates t ON t.id=v.template_id WHERE v.owner_id=$1 AND v.id = ANY($2) AND v.status='aprovado' AND t.status='ativo'`, [req.user.id, ids])).rows.map((r) => r.id);
  if (ok.length !== ids.length) throw badRequest('Uma ou mais avaliações selecionadas não estão aprovadas na biblioteca.');
  const token = randomToken(32);
  const row = await tx(async (c) => {
    const r = (await c.query(`INSERT INTO form_requests(owner_id, patient_id, token_hash, expires_at, data) VALUES ($1,$2,$3, now() + ($4 || ' days')::interval, $5) RETURNING *`,
      [req.user.id, p.id, sha256(Buffer.from(token)), String(b.days), seal({ versionIds: ids, recipient: b.recipient, respondent: b.respondent, message: b.message, sends: [{ at: new Date().toISOString(), kind: 'criado' }] })])).rows[0];
    for (const vid of ids) await c.query(`INSERT INTO form_responses(owner_id, request_id, version_id, data) VALUES ($1,$2,$3,$4)`, [req.user.id, r.id, vid, seal({ edits: {}, history: [] })]);
    return r;
  });
  await audit(req, 'forms.request_create', 'patient', p.id, { request: row.id, forms: ids.length });
  res.status(201).json({ id: row.id, link: publicUrl(req, token), expires_at: row.expires_at });
}));

async function mustRequest(uid, id) {
  if (!isUuid(id)) throw notFound('Envio');
  const r = await one('SELECT * FROM form_requests WHERE id=$1 AND owner_id=$2', [id, uid]);
  if (!r) throw notFound('Envio');
  return mapRequest(r);
}

// Reenviar = novo link (o anterior deixa de funcionar) e nova validade.
formsRouter.post('/requests/:id/resend', ah(async (req, res) => {
  const r = await mustRequest(req.user.id, req.params.id);
  const days = Math.min(120, Math.max(1, Number(req.body?.days) || LINK_DAYS));
  const token = randomToken(32);
  const { id, owner_id, patient_id, status, expires_at, opened_at, last_activity_at, completed_at, access_count, created_at, updated_at, expired, ...data } = r;
  data.sends = [...(data.sends || []), { at: new Date().toISOString(), kind: 'reenviado' }];
  const row = await one(`UPDATE form_requests SET token_hash=$3, expires_at=now() + ($4 || ' days')::interval, status=CASE WHEN status='revogado' THEN (CASE WHEN completed_at IS NULL THEN 'enviado' ELSE 'concluido' END) ELSE status END, data=$5, updated_at=now() WHERE id=$1 AND owner_id=$2 RETURNING expires_at`,
    [r.id, req.user.id, sha256(Buffer.from(token)), String(days), seal(data)]);
  await audit(req, 'forms.request_resend', 'patient', r.patient_id, { request: r.id });
  res.json({ link: publicUrl(req, token), expires_at: row.expires_at });
}));

formsRouter.post('/requests/:id/revoke', ah(async (req, res) => {
  const r = await mustRequest(req.user.id, req.params.id);
  await q(`UPDATE form_requests SET status='revogado', updated_at=now() WHERE id=$1 AND owner_id=$2`, [r.id, req.user.id]);
  await audit(req, 'forms.request_revoke', 'patient', r.patient_id, { request: r.id });
  res.json({ ok: true });
}));

// ======================= Respostas (área da terapeuta) =======================
async function mustResponse(uid, id) {
  if (!isUuid(id)) throw notFound('Resposta');
  const r = await loadResponseFull(uid, id);
  if (!r) throw notFound('Resposta');
  return r;
}

formsRouter.get('/responses/:id', ah(async (req, res) => {
  const r = await mustResponse(req.user.id, req.params.id);
  const v = await loadVersion(req.user.id, r.version_id);
  const p = await getPatient(req.user.id, r.patient_id);
  const outputs = (await q('SELECT * FROM form_outputs WHERE response_id=$1 AND owner_id=$2 ORDER BY seq DESC', [r.id, req.user.id])).rows.map(mapOutput)
    .map((o) => ({ ...o, statusLabel: AUDIT_LABEL[o.audit_status] }));
  await audit(req, 'forms.response_view', 'patient', r.patient_id, { response: r.id });
  res.json({ response: r, patient: { id: p.id, name: patientName(p) }, version: { id: v.id, code: v.code, name: v.template?.name, version: v.version, source_type: v.source_type, blocks: v.blocks }, outputs });
}));

const valueSchema = z.union([z.string().max(10000), z.boolean(), z.array(z.string().max(300)).max(40), z.null()]);

async function saveResponseData(uid, r, data) {
  const { id, owner_id, request_id, version_id, status, answers, submitted_at, created_at, updated_at, patient_id, request, ...rest } = r;
  await q('UPDATE form_responses SET data=$3, updated_at=now() WHERE id=$1 AND owner_id=$2', [r.id, uid, seal({ ...rest, ...data })]);
}

// Correção/complemento da terapeuta — guardada à parte, com motivo e histórico; a resposta dos responsáveis não é alterada.
formsRouter.put('/responses/:id/edits/:bid', ah(async (req, res) => {
  const r = await mustResponse(req.user.id, req.params.id);
  const { value, reason } = parse(z.object({ value: valueSchema, reason: z.string().max(1000).default('') }), req.body);
  const v = await loadVersion(req.user.id, r.version_id);
  const b = (v.blocks || []).find((x) => x.id === req.params.bid && answerable(x));
  if (!b) throw notFound('Pergunta');
  const edits = { ...(r.edits || {}), [b.id]: { value, reason, at: new Date().toISOString() } };
  const history = [...(r.history || []), { at: new Date().toISOString(), by: 'terapeuta', action: 'correcao', block: b.id, before: effectiveAnswers(r)[b.id] ?? null, after: value, reason }].slice(-1000);
  await saveResponseData(req.user.id, r, { edits, history });
  await audit(req, 'forms.response_edit', 'patient', r.patient_id, { response: r.id, block: b.id });
  res.json({ edits, history });
}));

formsRouter.delete('/responses/:id/edits/:bid', ah(async (req, res) => {
  const r = await mustResponse(req.user.id, req.params.id);
  const edits = { ...(r.edits || {}) };
  if (!edits[req.params.bid]) throw notFound('Correção');
  const before = edits[req.params.bid].value;
  delete edits[req.params.bid];
  const history = [...(r.history || []), { at: new Date().toISOString(), by: 'terapeuta', action: 'correcao_desfeita', block: req.params.bid, before, after: r.answers?.[req.params.bid] ?? null }].slice(-1000);
  await saveResponseData(req.user.id, r, { edits, history });
  res.json({ edits, history });
}));

formsRouter.post('/responses/:id/reopen', ah(async (req, res) => {
  const r = await mustResponse(req.user.id, req.params.id);
  const message = String(req.body?.message || '').slice(0, 2000);
  await q(`UPDATE form_responses SET status='reaberto', updated_at=now() WHERE id=$1 AND owner_id=$2`, [r.id, req.user.id]);
  await q(`UPDATE form_requests SET status='em_andamento', completed_at=NULL, updated_at=now() WHERE id=$1 AND owner_id=$2 AND status<>'revogado'`, [r.request_id, req.user.id]);
  await saveResponseData(req.user.id, r, { reopenMessage: message, history: [...(r.history || []), { at: new Date().toISOString(), by: 'terapeuta', action: 'reaberto', reason: message }] });
  await audit(req, 'forms.response_reopen', 'patient', r.patient_id, { response: r.id });
  res.json({ ok: true });
}));

formsRouter.post('/responses/:id/clarifications', ah(async (req, res) => {
  const r = await mustResponse(req.user.id, req.params.id);
  const { block, question } = parse(z.object({ block: z.string().max(20).default(''), question: z.string().trim().min(3).max(1000) }), req.body);
  const c = { id: randomToken(6), block, question, askedAt: new Date().toISOString(), answer: '', answeredAt: null };
  const clarifications = [...(r.clarifications || []), c];
  await saveResponseData(req.user.id, r, { clarifications, history: [...(r.history || []), { at: c.askedAt, by: 'terapeuta', action: 'esclarecimento_pedido', block, after: question }] });
  await q(`UPDATE form_requests SET status=CASE WHEN status='concluido' THEN 'em_andamento' ELSE status END, updated_at=now() WHERE id=$1 AND owner_id=$2 AND status<>'revogado'`, [r.request_id, req.user.id]);
  res.status(201).json({ clarifications });
}));

formsRouter.post('/responses/:id/analyze', ah(async (req, res) => {
  const r = await mustResponse(req.user.id, req.params.id);
  res.json(await analyzeResponse(req.user.id, r.id));
}));

formsRouter.post('/responses/:id/outputs', ah(async (req, res) => {
  const r = await mustResponse(req.user.id, req.params.id);
  if (!['concluido', 'reaberto', 'em_andamento'].includes(r.status) && !Object.keys(r.answers || {}).length && !Object.keys(r.edits || {}).length) throw conflict('Ainda não há respostas para preencher o documento.');
  const out = await generateOutput(req.user.id, r.id, { byUser: req.user.id });
  await audit(req, 'forms.output_generate', 'patient', r.patient_id, { response: r.id, output: out.id, status: out.audit_status });
  res.status(201).json(out);
}));

async function mustOutput(uid, id) {
  if (!isUuid(id)) throw notFound('Documento');
  const row = await one('SELECT o.*, r.request_id, rq.patient_id FROM form_outputs o JOIN form_responses r ON r.id=o.response_id JOIN form_requests rq ON rq.id=r.request_id WHERE o.id=$1 AND o.owner_id=$2', [id, uid]);
  if (!row) throw notFound('Documento');
  return mapOutput(row);
}

formsRouter.post('/outputs/:id/approve', ah(async (req, res) => {
  const o = await mustOutput(req.user.id, req.params.id);
  if (o.audit_status === 'erro_documento') throw conflict('Este documento reprovou na auditoria técnica (ERRO DE DOCUMENTO) e não pode ser aprovado. Corrija e gere uma nova versão.');
  if (o.audit_status === 'pendente_revisao' && req.body?.reviewed !== true) throw conflict('Confirme que revisou as pendências apontadas pela auditoria antes de aprovar.');
  await q('UPDATE form_outputs SET approved_at=now(), approved_by=$3 WHERE id=$1 AND owner_id=$2', [o.id, req.user.id, req.user.id]);
  await audit(req, 'forms.output_approve', 'patient', o.patient_id, { output: o.id, status: o.audit_status });
  res.json({ ok: true });
}));

formsRouter.get('/outputs/:id/download', ah(async (req, res) => {
  const o = await mustOutput(req.user.id, req.params.id);
  const fid = req.query.format === 'pdf' ? o.pdf_file_id : o.file_id;
  if (!fid) throw notFound('Arquivo');
  const f = await getFile(req.user.id, fid);
  await audit(req, 'forms.output_download', 'patient', o.patient_id, { output: o.id, format: req.query.format || 'original' });
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Disposition', `${req.query.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
  if (req.query.inline) { res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'"); res.setHeader('X-Frame-Options', 'SAMEORIGIN'); }
  res.send(f.buffer);
}));

// ZIP completo de um envio: documentos preenchidos (última versão), relatórios de auditoria e respostas.
formsRouter.get('/requests/:id/zip', ah(async (req, res) => {
  const r = await mustRequest(req.user.id, req.params.id);
  const p = await getPatient(req.user.id, r.patient_id);
  const zip = new JSZip();
  const resp = (await q('SELECT id FROM form_responses WHERE request_id=$1 AND owner_id=$2', [r.id, req.user.id])).rows;
  const outs = await latestOutputs(req.user.id, resp.map((x) => x.id));
  let n = 0;
  for (const { id } of resp) {
    const full = await loadResponseFull(req.user.id, id);
    const v = await loadVersion(req.user.id, full.version_id);
    const folder = zip.folder(`${v.code} ${v.template?.name || 'Questionario'}`.replace(/[^\p{L}\p{N} ._-]+/gu, ' ').trim());
    const o = outs.get(id);
    if (o) {
      const f = await getFile(req.user.id, o.file_id);
      folder.file(f.filename, f.buffer);
      if (o.pdf_file_id && o.pdf_file_id !== o.file_id) { const pf = await getFile(req.user.id, o.pdf_file_id); folder.file(pf.filename, pf.buffer); }
      folder.file('Auditoria.txt', auditText(o));
      n++;
    }
    folder.file('Respostas.txt', answersText(v, full));
  }
  await audit(req, 'forms.zip', 'patient', p.id, { request: r.id, documents: n });
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`Questionarios - ${patientName(p)} - ${new Date().toISOString().slice(0, 10)}.zip`)}`);
  res.send(buf);
}));

export function auditText(o) {
  const lines = [`AUDITORIA DO DOCUMENTO EXPORTADO`, `Arquivo: ${o.filename}`, `Documento: ${o.templateCode} — ${o.templateName} (versão ${o.versionNumber})`, `Data da auditoria: ${new Date(o.checkedAt).toLocaleString('pt-BR')}`,
    `Resultado: ${AUDIT_LABEL[o.audit_status] || o.statusLabel}`, `Aprovação final da terapeuta: ${o.approved_at ? new Date(o.approved_at).toLocaleString('pt-BR') : 'pendente'}`, '', 'VERIFICAÇÕES TÉCNICAS (feitas no arquivo exportado)'];
  for (const c of o.technical?.checks || []) lines.push(`[${c.ok ? 'OK' : 'FALHOU'}] ${c.name}${c.detail ? ` — ${c.detail}` : ''}`);
  if (o.technical?.problems?.length) { lines.push('', 'PROBLEMAS'); for (const p of o.technical.problems) lines.push(`- ${p.text}`); }
  lines.push('', 'CONFERÊNCIA PERGUNTA A PERGUNTA');
  for (const r of o.technical?.rows || []) lines.push(`${r.ok ? 'OK ' : 'ERRO'} | ${r.number ? `${r.number}. ` : ''}${r.question.replace(/\s+/g, ' ').slice(0, 120)} | resposta: ${r.inserted || '(sem resposta)'}${r.edited ? ` (corrigida pela terapeuta; original: ${r.original || '—'})` : ''} | campo: ${r.target} | no arquivo: ${r.inFile || '(vazio)'}`);
  lines.push('', 'ANÁLISE INTELIGENTE');
  if (o.intelligent?.error) lines.push(o.intelligent.error);
  if (o.intelligent?.summary) lines.push(o.intelligent.summary);
  for (const i of o.intelligent?.issues || []) lines.push(`- [${i.category} / ${i.severity}] ${i.problem}`);
  return lines.join('\n');
}

function answersText(v, r) {
  const lines = [`${v.code} — ${v.template?.name} (versão ${v.version})`, `Situação: ${r.status}${r.submitted_at ? ` — enviado em ${new Date(r.submitted_at).toLocaleString('pt-BR')}` : ''}`, ''];
  for (const b of v.blocks || []) {
    if (['secao', 'subtitulo'].includes(b.type)) { lines.push('', b.text.toUpperCase()); continue; }
    if (!answerable(b)) continue;
    const orig = displayAnswer(b, r.answers?.[b.id]);
    const ed = r.edits?.[b.id];
    lines.push(`${b.number ? `${b.number}. ` : ''}${b.text}`, `   Responsáveis: ${orig || '(sem resposta)'}`);
    if (ed) lines.push(`   Correção da terapeuta: ${displayAnswer(b, ed.value)}${ed.reason ? ` (motivo: ${ed.reason})` : ''}`);
  }
  for (const c of r.clarifications || []) lines.push('', `Esclarecimento pedido: ${c.question}`, `Resposta da família: ${c.answer || '(aguardando)'}`);
  return lines.join('\n');
}

// ======================= Painel =======================
formsRouter.get('/dashboard', ah(async (req, res) => {
  const uid = req.user.id;
  const [patients, reqs, resp, versions, outputs] = await Promise.all([
    one(`SELECT count(*)::int n FROM patients WHERE owner_id=$1 AND status='ativo'`, [uid]),
    q(`SELECT status, (expires_at < now()) expired, count(*)::int n FROM form_requests WHERE owner_id=$1 GROUP BY 1,2`, [uid]),
    q(`SELECT status, count(*)::int n FROM form_responses WHERE owner_id=$1 GROUP BY 1`, [uid]),
    one(`SELECT count(*) FILTER (WHERE status='conferencia')::int conf, count(*) FILTER (WHERE status='processando')::int proc, count(*) FILTER (WHERE status='erro')::int err FROM form_versions WHERE owner_id=$1`, [uid]),
    one(`SELECT count(*) FILTER (WHERE approved_at IS NULL)::int awaiting, count(*) FILTER (WHERE audit_status='erro_documento')::int errors, count(*) FILTER (WHERE audit_status='pendente_revisao' AND approved_at IS NULL)::int pending
         FROM (SELECT DISTINCT ON (response_id) * FROM form_outputs WHERE owner_id=$1 ORDER BY response_id, seq DESC) o`, [uid]),
  ]);
  const rs = Object.fromEntries(resp.rows.map((r) => [r.status, r.n]));
  const sent = reqs.rows.reduce((a, r) => a + r.n, 0);
  const recent = await requestsFor(uid, { limit: 40 });
  const pids = [...new Set(recent.map((r) => r.patient_id))];
  const names = pids.length ? Object.fromEntries((await q('SELECT id, data FROM patients WHERE owner_id=$1 AND id = ANY($2)', [uid, pids])).rows.map((r) => { const d = open(r.data); return [r.id, d.name || d.identifier]; })) : {};
  const awaitingAnswer = (await one(`SELECT count(*)::int n FROM form_responses r WHERE r.owner_id=$1 AND r.status='concluido' AND NOT EXISTS (SELECT 1 FROM form_outputs o WHERE o.response_id=r.id)`, [uid])).n;
  res.json({
    counts: {
      patients: patients.n, links: sent, linksActive: reqs.rows.filter((r) => !r.expired && r.status !== 'revogado' && r.status !== 'concluido').reduce((a, r) => a + r.n, 0),
      forms: Object.values(rs).reduce((a, b) => a + b, 0), notStarted: rs.nao_iniciado || 0, inProgress: (rs.em_andamento || 0) + (rs.reaberto || 0), completed: rs.concluido || 0,
      pending: (outputs.pending || 0) + (outputs.errors || 0) + awaitingAnswer, docsToConfer: versions.conf, docsProcessing: versions.proc, docsError: versions.err, outputsAwaitingApproval: outputs.awaiting || 0,
    },
    recent: recent.map((r) => ({ ...r, patient_name: names[r.patient_id] || '' })),
  });
}));

export { squash, verifyBlock };
