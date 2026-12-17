// Relatório consolidado: criação, documentos-fonte, leitura inteligente e consolidação.
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { q, one, tx } from '../db/pool.js';
import { seal, open, sha256 } from '../lib/crypto.js';
import { ah, parse, badRequest, conflict, notFound, AppError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { config } from '../config.js';
import { getPatient, getReport, getTemplate, saveFile, isUuid, mapReport } from '../services/repo.js';
import { getSettings } from '../services/settings.js';
import { detectImportType, mimeFor } from '../services/importExtract.js';
import { loadSources, enqueueSource, sourceSummary, runConsolidation, sourcesHash, decodeForDisplay, resolvePatientFromDocs, resolvePatientFillConflict, refreshPatientFill } from '../services/consolidation.js';
import { extractWithVision } from '../services/importer.js';
import { identifyLocally } from '../services/importIdentify.js';
import { patientSchema } from './patients.js';
import { aiInfo } from '../ai/provider.js';
import { REPORT_KINDS, kindLabel } from '../../shared/schema.js';
import { domainLabel } from '../ai/tasks.js';

export const consolidationRouter = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 30 } });
const KINDS = REPORT_KINDS.map((k) => k.v);
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

async function consolidatedReport(userId, id) {
  const r = await getReport(userId, id);
  if (!r.consolidation) throw badRequest('Este relatório não é um relatório consolidado.');
  return r;
}
const assertOpen = (r) => { if (r.status === 'aprovado') throw conflict('O relatório está aprovado. Reabra para edição antes de alterar os documentos.'); };

// Um único relatório final por criança: devolve o existente (reabrindo se estava aprovado, quando pedido) ou cria.
export async function finalReportFor(req, patient, b = {}, { reopen = false, reason = '' } = {}) {
  const rows = (await q('SELECT * FROM reports WHERE owner_id=$1 AND patient_id=$2 ORDER BY created_at DESC', [req.user.id, patient.id])).rows;
  const row = rows.find((r) => !!open(r.data).consolidation) || null;
  if (row) {
    if (reopen && row.status === 'aprovado') {
      const cur = open(row.data);
      cur.reopened = { at: new Date().toISOString(), reason };
      const up = await one(`UPDATE reports SET status='rascunho', approved_at=NULL, approved_by=NULL, data=$3, version=version+1, updated_at=now() WHERE id=$1 AND owner_id=$2 RETURNING *`, [row.id, req.user.id, seal(cur)]);
      await audit(req, 'report.reopen', 'report', row.id, { reason: 'novos documentos' });
      return { row: up, existing: true, reopened: true };
    }
    return { row, existing: true, reopened: false };
  }
  return { row: await createConsolidated(req, patient, { kind: 'avaliacao_inicial', ...b }), existing: false, reopened: false };
}

async function createConsolidated(req, patient, b) {
  let templateId = b.template_id || null;
  if (templateId) await getTemplate(req.user.id, templateId);
  else templateId = (await one(`SELECT id FROM templates WHERE owner_id=$1 AND status='pronto' ORDER BY (kind=$2) DESC, is_default DESC, created_at DESC LIMIT 1`, [req.user.id, b.kind]))?.id || null;
  const data = { title: b.title || `Relatório consolidado — ${patient.name || patient.identifier}`, steps: ['complemento'], values: {}, analysis: null, review: null, consolidation: { result: null, at: null }, ...(b.extra || {}) };
  const row = await one(`INSERT INTO reports(owner_id, patient_id, template_id, kind, assessment_date, data) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [req.user.id, patient.id, templateId, b.kind, b.assessment_date || today(), seal(data)]);
  await audit(req, 'report.create', 'report', row.id, { kind: b.kind, consolidated: true });
  return row;
}

// Guarda o arquivo no prontuário (sem duplicar) e o registra como documento-fonte do relatório.
async function addFileSource(req, report, { filename, mimetype, buffer, type, hash, allowVision, pre }) {
  const attached = await one(`SELECT pf.id pfid, f.id fid FROM patient_files pf JOIN files f ON f.id=pf.file_id WHERE pf.owner_id=$1 AND pf.patient_id=$2 AND f.sha256=$3 LIMIT 1`, [req.user.id, report.patient_id, hash]);
  let fileId, pfId;
  if (attached) { fileId = attached.fid; pfId = attached.pfid; }
  else {
    const saved = await saveFile(req.user.id, { filename, mime: mimetype && mimetype !== 'application/octet-stream' ? mimetype : mimeFor(type), buffer });
    fileId = saved.id;
    pfId = (await one('INSERT INTO patient_files(owner_id, patient_id, file_id, doc_date, data) VALUES ($1,$2,$3,NULL,$4) RETURNING id',
      [req.user.id, report.patient_id, fileId, seal({ filename, title: filename.replace(/\.[^.]+$/, ''), description: 'Documento original usado no relatório consolidado.', report_id: report.id })])).id;
  }
  const row = await one(`INSERT INTO report_sources(owner_id, report_id, kind, status, file_id, file_sha256, data) VALUES ($1,$2,'arquivo','processando',$3,$4,$5) RETURNING *`,
    [req.user.id, report.id, fileId, hash, seal({ filename, title: filename, allowVision, patient_file_id: pfId, ...(pre ? { pre } : {}) })]);
  enqueueSource(req.user.id, row.id);
  return row;
}

// Criação do relatório consolidado (um por criança, quantos documentos forem necessários).
consolidationRouter.post('/consolidated', ah(async (req, res) => {
  const b = parse(z.object({ patient_id: z.string(), kind: z.enum(KINDS).default('avaliacao_inicial'), template_id: z.string().nullable().optional(), title: z.string().max(200).optional(), assessment_date: dateStr.optional() }), req.body);
  const patient = await getPatient(req.user.id, b.patient_id);
  const f = await finalReportFor(req, patient, b);
  res.status(f.existing ? 200 : 201).json({ ...mapReport(f.row), existing: f.existing });
}));

// Envio dos documentos SEM escolher a criança: identifica pelos documentos; se não estiver cadastrada, cadastra.
consolidationRouter.post('/consolidated/from-files', upload.array('files', 30), ah(async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw badRequest('Selecione os documentos da criança.');
  const kind = KINDS.includes(req.body.kind) ? req.body.kind : 'avaliacao_inicial';
  const templateId = req.body.template_id && isUuid(req.body.template_id) ? req.body.template_id : null;
  const allowVision = req.body.allowVision === 'true';
  const settings = await getSettings(req.user.id);
  const aiReady = settings.ai.enabled && aiInfo().configured;
  const prepared = [];
  const rejected = [];
  for (const f of files) {
    const filename = Buffer.from(f.originalname, 'latin1').toString('utf8');
    let type;
    try { type = detectImportType(filename, f.mimetype); } catch (e) { rejected.push({ filename, error: e.message }); continue; }
    const hash = sha256(f.buffer);
    if (prepared.some((p) => p.hash === hash)) { rejected.push({ filename, skipped: true, error: 'Arquivo repetido no envio.' }); continue; }
    let pre = null; let local = null; let text = '';
    try {
      const { ex, warnings } = await extractWithVision(req.user.id, { buffer: f.buffer, filename, mime: f.mimetype }, { allowVision, aiReady });
      pre = { lines: ex.lines, method: ex.method, ocrConfidence: ex.ocrConfidence, warnings };
      local = identifyLocally(ex.lines); text = ex.text;
    } catch { /* a leitura será tentada de novo e o erro aparecerá no documento */ }
    prepared.push({ filename, mimetype: f.mimetype, buffer: f.buffer, type, hash, pre, local, text });
  }
  if (!prepared.length) throw badRequest(rejected[0]?.error || 'Nenhum arquivo válido.');
  const decision = await resolvePatientFromDocs(req.user.id, prepared);
  if (decision.error) throw badRequest(decision.error, { rejected });
  let patient = decision.existing;
  let created = false;
  if (!patient) {
    const data = parse(patientSchema, decision.create);
    const row = await one('INSERT INTO patients(owner_id, data, next_reassessment) VALUES ($1,$2,NULL) RETURNING *', [req.user.id, seal(data)]);
    patient = { id: row.id, ...data };
    created = true;
    await audit(req, 'patient.create', 'patient', row.id, { via: 'documentos' });
  }
  const autoInfo = { created, reasons: decision.reasons || [], warnings: decision.warnings, at: new Date().toISOString() };
  const f = await finalReportFor(req, patient, { kind, template_id: templateId, extra: { auto_patient: autoInfo } }, { reopen: true, reason: 'Novos documentos enviados' });
  const report = f.row;
  const existingSources = f.existing ? await loadSources(req.user.id, report.id) : [];
  let added = 0;
  for (const p of prepared) {
    if (existingSources.some((x) => x.file_sha256 === p.hash)) { rejected.push({ filename: p.filename, skipped: true, error: 'Este documento já está no relatório final desta criança.' }); continue; }
    await addFileSource(req, report, { ...p, allowVision }); added++;
  }
  if (f.existing) decision.warnings.unshift(`Os documentos foram acrescentados ao relatório final que ${patient.name} já tinha${f.reopened ? ' (ele estava aprovado e foi reaberto; a versão aprovada está no histórico de versões)' : ''}. Consolide novamente e gere o relatório para incluir as novas informações.`);
  if (created && settings.ai.requireConsent) decision.warnings.push('Como a exigência de consentimento para IA está ativa, registre o consentimento no cadastro da criança para a leitura dos documentos.');
  await audit(req, 'report.sources_upload', 'report', report.id, { files: prepared.length, patient_created: created });
  res.status(201).json({ report_id: report.id, patient_id: patient.id, patient_name: patient.name, patient_created: created, existing_report: f.existing, reopened: f.reopened, added, reasons: decision.reasons || [], warnings: decision.warnings, rejected });
}));

consolidationRouter.get('/:id/sources', ah(async (req, res) => {
  const r = await consolidatedReport(req.user.id, req.params.id);
  const list = await loadSources(req.user.id, r.id);
  res.json({ sources: list.map(sourceSummary), patient_fill: r.patient_fill || null, stale: !!r.consolidation.at && r.consolidation.sources_hash !== sourcesHash(await loadSources(req.user.id, r.id, { full: true })) });
}));

// Leitura detalhada de um documento (para a terapeuta conferir).
consolidationRouter.get('/:id/sources/:sid', ah(async (req, res) => {
  const r = await consolidatedReport(req.user.id, req.params.id);
  if (!isUuid(req.params.sid)) throw notFound('Documento');
  const s = (await loadSources(req.user.id, r.id, { full: true })).find((x) => x.id === req.params.sid);
  if (!s) throw notFound('Documento');
  const patient = await getPatient(req.user.id, r.patient_id);
  const settings = await getSettings(req.user.id);
  const ex = s.extraction ? decodeForDisplay(patient, settings, s.extraction) : null;
  if (ex) for (const it of ex.items) it.domain_label = domainLabel(it.domain);
  res.json({ ...sourceSummary(s), lines: s.lines || [], extraction: ex });
}));

// Envio de vários arquivos de uma vez.
consolidationRouter.post('/:id/sources', upload.array('files', 30), ah(async (req, res) => {
  const r = await consolidatedReport(req.user.id, req.params.id);
  assertOpen(r);
  const files = req.files || [];
  if (!files.length) throw badRequest('Selecione ao menos um arquivo.');
  const allowVision = req.body.allowVision === 'true';
  const existing = await loadSources(req.user.id, r.id);
  const out = [];
  for (const f of files) {
    const filename = Buffer.from(f.originalname, 'latin1').toString('utf8');
    let t;
    try { t = detectImportType(filename, f.mimetype); } catch (e) { out.push({ filename, error: e.message }); continue; }
    const hash = sha256(f.buffer);
    if (existing.some((s) => s.file_sha256 === hash) || out.some((o) => o.sha === hash)) { out.push({ filename, skipped: true, reason: 'Este arquivo já está entre os documentos deste relatório.' }); continue; }
    const row = await addFileSource(req, r, { filename, mimetype: f.mimetype, buffer: f.buffer, type: t, hash, allowVision });
    out.push({ id: row.id, filename, sha: hash });
  }
  await audit(req, 'report.sources_upload', 'report', r.id, { files: out.filter((o) => o.id).length });
  res.status(201).json(out.map(({ sha, ...o }) => o));
}));

// Documentos que já estão no prontuário (anexos ou relatórios da plataforma, inclusive importados).
consolidationRouter.get('/:id/sources-available', ah(async (req, res) => {
  const r = await consolidatedReport(req.user.id, req.params.id);
  const used = await loadSources(req.user.id, r.id);
  const files = (await q(`SELECT pf.id, pf.file_id, pf.doc_date, pf.data, f.mime, f.size FROM patient_files pf JOIN files f ON f.id=pf.file_id WHERE pf.owner_id=$1 AND pf.patient_id=$2 ORDER BY pf.doc_date DESC NULLS LAST`, [req.user.id, r.patient_id])).rows
    .filter((x) => !used.some((u) => u.file_id === x.file_id))
    .filter((x) => { try { detectImportType(open(x.data).filename, x.mime); return true; } catch { return false; } })
    .map((x) => { const d = open(x.data); return { id: x.id, title: d.title || d.filename, filename: d.filename, doc_date: x.doc_date, size: x.size }; });
  const reports = (await q(`SELECT id, kind, status, assessment_date, data, content IS NOT NULL has_content FROM reports WHERE owner_id=$1 AND patient_id=$2 AND id<>$3 ORDER BY assessment_date DESC NULLS LAST`, [req.user.id, r.patient_id, r.id])).rows
    .filter((x) => x.has_content && !used.some((u) => u.origin_report_id === x.id))
    .map((x) => { const d = open(x.data); return { id: x.id, kind: x.kind, kind_label: kindLabel(x.kind), status: x.status, assessment_date: x.assessment_date, title: d.title, imported: !!d.imported, consolidated: !!d.consolidation }; })
    .filter((x) => !x.consolidated);
  res.json({ files, reports });
}));

consolidationRouter.post('/:id/sources/existing', ah(async (req, res) => {
  const r = await consolidatedReport(req.user.id, req.params.id);
  assertOpen(r);
  const b = parse(z.object({ patient_file_ids: z.array(z.string()).max(50).default([]), report_ids: z.array(z.string()).max(50).default([]) }), req.body);
  const used = await loadSources(req.user.id, r.id);
  const created = [];
  for (const pfid of b.patient_file_ids) {
    if (!isUuid(pfid)) continue;
    const pf = await one(`SELECT pf.id, pf.file_id, pf.doc_date, pf.data, f.sha256 FROM patient_files pf JOIN files f ON f.id=pf.file_id WHERE pf.id=$1 AND pf.owner_id=$2 AND pf.patient_id=$3`, [pfid, req.user.id, r.patient_id]);
    if (!pf || used.some((u) => u.file_id === pf.file_id)) continue;
    const d = open(pf.data);
    const row = await one(`INSERT INTO report_sources(owner_id, report_id, kind, status, file_id, file_sha256, doc_date, data) VALUES ($1,$2,'arquivo','processando',$3,$4,$5,$6) RETURNING id`,
      [req.user.id, r.id, pf.file_id, pf.sha256, pf.doc_date, seal({ filename: d.filename, title: d.title || d.filename, patient_file_id: pf.id, allowVision: false })]);
    enqueueSource(req.user.id, row.id); created.push(row.id);
  }
  for (const rid of b.report_ids) {
    if (!isUuid(rid) || rid === r.id || used.some((u) => u.origin_report_id === rid)) continue;
    const o = await getReport(req.user.id, rid).catch(() => null);
    if (!o || o.patient_id !== r.patient_id || !o.content) continue;
    const row = await one(`INSERT INTO report_sources(owner_id, report_id, kind, status, origin_report_id, doc_date, data) VALUES ($1,$2,'relatorio','processando',$3,$4,$5) RETURNING id`,
      [req.user.id, r.id, o.id, o.assessment_date, seal({ filename: `${kindLabel(o.kind)} de ${o.assessment_date ? o.assessment_date.split('-').reverse().join('/') : 's/d'}`, title: o.title || kindLabel(o.kind), file_id: o.imported?.file_id || null })]);
    enqueueSource(req.user.id, row.id); created.push(row.id);
  }
  await audit(req, 'report.sources_add_existing', 'report', r.id, { count: created.length });
  res.status(201).json({ created });
}));

consolidationRouter.post('/:id/sources/:sid/retry', ah(async (req, res) => {
  const r = await consolidatedReport(req.user.id, req.params.id);
  assertOpen(r);
  if (!isUuid(req.params.sid)) throw notFound('Documento');
  const row = await one('SELECT * FROM report_sources WHERE id=$1 AND report_id=$2 AND owner_id=$3', [req.params.sid, r.id, req.user.id]);
  if (!row) throw notFound('Documento');
  const d = open(row.data);
  await q(`UPDATE report_sources SET status='processando', data=$2, updated_at=now() WHERE id=$1`, [row.id, seal({ ...d, allowVision: req.body?.allowVision === true || !!d.allowVision, error: null })]);
  enqueueSource(req.user.id, row.id);
  res.json({ ok: true });
}));

// Data do documento informada pela terapeuta (quando não está escrita).
consolidationRouter.put('/:id/sources/:sid', ah(async (req, res) => {
  const r = await consolidatedReport(req.user.id, req.params.id);
  assertOpen(r);
  const b = parse(z.object({ doc_date: dateStr.nullable() }), req.body);
  const row = await one('UPDATE report_sources SET doc_date=$4, updated_at=now() WHERE id=$1 AND report_id=$2 AND owner_id=$3 RETURNING id', [req.params.sid, r.id, req.user.id, b.doc_date]);
  if (!row) throw notFound('Documento');
  res.json({ ok: true });
}));

// Remover um documento da consolidação. O original permanece no prontuário, salvo se a terapeuta pedir para removê-lo
// (útil quando o arquivo era de outra criança).
consolidationRouter.delete('/:id/sources/:sid', ah(async (req, res) => {
  const r = await consolidatedReport(req.user.id, req.params.id);
  assertOpen(r);
  if (!isUuid(req.params.sid)) throw notFound('Documento');
  const row = await one('DELETE FROM report_sources WHERE id=$1 AND report_id=$2 AND owner_id=$3 RETURNING *', [req.params.sid, r.id, req.user.id]);
  if (!row) throw notFound('Documento');
  const d = open(row.data);
  if (req.body?.remove_original && d.patient_file_id) {
    const pf = await one('SELECT data, file_id FROM patient_files WHERE id=$1 AND owner_id=$2', [d.patient_file_id, req.user.id]);
    if (pf && open(pf.data).report_id === r.id) {
      await tx(async (c) => {
        await c.query('DELETE FROM patient_files WHERE id=$1 AND owner_id=$2', [d.patient_file_id, req.user.id]);
        await c.query('DELETE FROM files WHERE id=$1 AND owner_id=$2 AND NOT EXISTS (SELECT 1 FROM patient_files WHERE file_id=$1) AND NOT EXISTS (SELECT 1 FROM report_sources WHERE file_id=$1)', [pf.file_id, req.user.id]);
      });
    }
  }
  await audit(req, 'report.source_remove', 'report', r.id, { removed_original: !!req.body?.remove_original });
  res.json({ ok: true });
}));

// Consolidação: cruza todos os documentos lidos.
consolidationRouter.post('/:id/consolidate', ah(async (req, res) => {
  const r = await consolidatedReport(req.user.id, req.params.id);
  assertOpen(r);
  const patient = await getPatient(req.user.id, r.patient_id);
  const s = await getSettings(req.user.id);
  if (!s.ai.enabled) throw new AppError(403, 'O uso da IA está desativado nas configurações de privacidade.');
  if (s.ai.requireConsent && !patient.consentAi?.granted) throw new AppError(403, 'Esta criança não tem consentimento registrado para uso de IA.');
  const result = await runConsolidation(req.user.id, r.id);
  const row = await tx(async (c) => {
    const cur = (await c.query('SELECT data FROM reports WHERE id=$1 AND owner_id=$2 FOR UPDATE', [r.id, req.user.id])).rows[0];
    const data = open(cur.data);
    data.consolidation = result;
    return (await c.query('UPDATE reports SET data=$3, version=version+1, updated_at=now() WHERE id=$1 AND owner_id=$2 RETURNING *', [r.id, req.user.id, seal(data)])).rows[0];
  });
  await audit(req, 'report.consolidate', 'report', r.id, { documents: result.doc_map.length });
  res.json({ consolidation: decodeForDisplay(patient, s, mapReport(row).consolidation) });
}));

// Avaliação importada entra automaticamente no relatório final da criança.
export async function addReportToFinal(req, patientId, originReportId, { template_id = null, kind = 'avaliacao_inicial' } = {}) {
  const patient = await getPatient(req.user.id, patientId);
  const f = await finalReportFor(req, patient, { kind, template_id }, { reopen: true, reason: 'Nova avaliação importada' });
  const used = await loadSources(req.user.id, f.row.id);
  if (used.some((u) => u.origin_report_id === originReportId)) return { report_id: f.row.id, existing: f.existing, reopened: f.reopened };
  const o = await getReport(req.user.id, originReportId);
  const row = await one(`INSERT INTO report_sources(owner_id, report_id, kind, status, origin_report_id, doc_date, data) VALUES ($1,$2,'relatorio','processando',$3,$4,$5) RETURNING id`,
    [req.user.id, f.row.id, o.id, o.assessment_date, seal({ filename: o.imported?.filename || `${kindLabel(o.kind)} de ${o.assessment_date ? o.assessment_date.split('-').reverse().join('/') : 's/d'}`, title: o.imported?.filename || o.title || kindLabel(o.kind), file_id: o.imported?.file_id || null })]);
  enqueueSource(req.user.id, row.id);
  return { report_id: f.row.id, existing: f.existing, reopened: f.reopened };
}

// Dados da criança encontrados nos documentos: escolher entre valores diferentes (ou manter o cadastro).
consolidationRouter.post('/:id/patient-fill', ah(async (req, res) => {
  const r = await consolidatedReport(req.user.id, req.params.id);
  const b = parse(z.object({ field: z.string().max(40), value: z.string().max(2000).optional(), keep: z.boolean().optional() }), req.body);
  await resolvePatientFillConflict(req.user.id, r.id, b.field, b.value, !!b.keep);
  await audit(req, 'patient.autofill_choice', 'patient', r.patient_id, { field: b.field, kept: !!b.keep });
  const after = await getReport(req.user.id, r.id);
  res.json({ patient_fill: after.patient_fill || null });
}));
