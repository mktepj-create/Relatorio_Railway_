import express from 'express';
import { sniffFile, INLINE_SAFE } from '../lib/fileType.js';
import multer from 'multer';
import { z } from 'zod';
import { q, one, tx } from '../db/pool.js';
import { seal, open } from '../lib/crypto.js';
import { ah, parse, conflict, badRequest } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { config } from '../config.js';
import { getPatient, mapPatient, mapReport, saveFile, getFile, isUuid } from '../services/repo.js';
import { ageAt, kindLabel } from '../../shared/schema.js';

export const patientsRouter = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024 } });

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'data no formato AAAA-MM-DD').or(z.literal('')).nullable().optional();
export const patientSchema = z.object({
  name: z.string().trim().max(160).optional().default(''),
  identifier: z.string().trim().max(60).optional().default(''),
  birthDate: dateStr,
  sex: z.string().max(30).optional().default(''),
  guardians: z.array(z.object({ name: z.string().max(160).default(''), relation: z.string().max(60).default(''), phone: z.string().max(40).default(''), email: z.string().max(160).default('') })).max(6).default([]),
  diagnosis: z.string().max(2000).optional().default(''),
  diagnosisSource: z.string().max(300).optional().default(''),
  school: z.string().max(300).optional().default(''),
  startDate: dateStr,
  frequency: z.string().max(120).optional().default(''),
  therapist: z.string().max(160).optional().default(''),
  notes: z.string().max(10000).optional().default(''),
  nextReassessment: dateStr,
  schedule: z.array(z.object({ weekday: z.number().int().min(0).max(6), time: z.string().regex(/^\d{2}:\d{2}$/) })).max(14).default([]),
  consentAi: z.object({ granted: z.boolean().default(false), date: z.string().max(10).optional().default(''), notes: z.string().max(500).optional().default('') }).default({ granted: false }),
}).refine((p) => p.name || p.identifier, { message: 'Informe o nome ou uma identificação da criança', path: ['name'] });

const withAge = (p) => ({ ...p, age: ageAt(p.birthDate)?.text || null });

patientsRouter.get('/', ah(async (req, res) => {
  const status = req.query.status === 'arquivado' ? 'arquivado' : req.query.status === 'todos' ? null : 'ativo';
  const term = String(req.query.q || '').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const rows = (await q(`
    SELECT p.*, (SELECT count(*)::int FROM reports r WHERE r.patient_id=p.id AND r.owner_id=p.owner_id) reports_count,
           (SELECT max(r.updated_at) FROM reports r WHERE r.patient_id=p.id AND r.owner_id=p.owner_id) last_report_at,
           (SELECT max(a.session_date) FROM attendances a WHERE a.patient_id=p.id AND a.owner_id=p.owner_id) last_session
    FROM patients p WHERE p.owner_id=$1 ${status ? 'AND p.status=$2' : ''}`, status ? [req.user.id, status] : [req.user.id])).rows;
  let list = rows.map((r) => withAge(mapPatient(r)));
  if (term) {
    const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    list = list.filter((p) => norm(p.name).includes(term) || norm(p.identifier).includes(term) || p.guardians?.some((g) => norm(g.name).includes(term)));
  }
  list.sort((a, b) => (a.name || a.identifier).localeCompare(b.name || b.identifier, 'pt-BR'));
  res.json(list.map(({ notes, ...p }) => p));
}));

patientsRouter.post('/', ah(async (req, res) => {
  const p = parse(patientSchema, req.body);
  const row = await one('INSERT INTO patients(owner_id, data, next_reassessment) VALUES ($1,$2,$3) RETURNING *',
    [req.user.id, seal(p), p.nextReassessment || null]);
  await audit(req, 'patient.create', 'patient', row.id);
  res.status(201).json(withAge(mapPatient(row)));
}));

patientsRouter.get('/:id', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.id);
  res.json(withAge(p));
}));

patientsRouter.put('/:id', ah(async (req, res) => {
  await getPatient(req.user.id, req.params.id);
  const version = Number(req.body?.version);
  const p = parse(patientSchema, req.body);
  const row = await one(`UPDATE patients SET data=$3, next_reassessment=$4, version=version+1, updated_at=now()
                         WHERE id=$1 AND owner_id=$2 ${version ? 'AND version=$5' : ''} RETURNING *`,
  version ? [req.params.id, req.user.id, seal(p), p.nextReassessment || null, version] : [req.params.id, req.user.id, seal(p), p.nextReassessment || null]);
  if (!row) throw conflict('Este cadastro foi alterado em outra janela. Recarregue a página para ver a versão atual.');
  await audit(req, 'patient.update', 'patient', row.id);
  res.json(withAge(mapPatient(row)));
}));

patientsRouter.post('/:id/archive', ah(async (req, res) => {
  await getPatient(req.user.id, req.params.id);
  const archive = req.body?.archive !== false;
  const row = await one(`UPDATE patients SET status=$3, archived_at=$4, updated_at=now() WHERE id=$1 AND owner_id=$2 RETURNING *`,
    [req.params.id, req.user.id, archive ? 'arquivado' : 'ativo', archive ? new Date() : null]);
  await audit(req, archive ? 'patient.archive' : 'patient.unarchive', 'patient', row.id);
  res.json(withAge(mapPatient(row)));
}));

// Exclusão definitiva: exige digitar o nome (ou identificação) exatamente.
patientsRouter.delete('/:id', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.id);
  const expected = (p.name || p.identifier).trim().toLowerCase();
  if (String(req.body?.confirm || '').trim().toLowerCase() !== expected) {
    throw badRequest('Para excluir definitivamente, digite o nome da criança exatamente como cadastrado.');
  }
  await tx(async (c) => {
    const files = (await c.query('SELECT file_id FROM patient_files WHERE patient_id=$1', [p.id])).rows.map((r) => r.file_id);
    // Importações da criança guardam o texto lido dos documentos: saem junto (exclusão definitiva, LGPD).
    const imps = (await c.query('SELECT file_id FROM imports WHERE patient_id=$1 AND owner_id=$2 AND file_id IS NOT NULL', [p.id, req.user.id])).rows.map((r) => r.file_id);
    await c.query('DELETE FROM imports WHERE patient_id=$1 AND owner_id=$2', [p.id, req.user.id]);
    files.push(...imps);
    await c.query('DELETE FROM patients WHERE id=$1 AND owner_id=$2', [p.id, req.user.id]);
    if (files.length) await c.query('DELETE FROM files WHERE id = ANY($1) AND owner_id=$2', [files, req.user.id]);
  });
  await audit(req, 'patient.delete_permanent', 'patient', p.id);
  res.json({ ok: true });
}));

// Linha do tempo do prontuário: relatórios, atendimentos, objetivos e documentos.
patientsRouter.get('/:id/timeline', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.id);
  const [reports, sessions, goals, docs, comps] = await Promise.all([
    q('SELECT id, kind, status, assessment_date, approved_at, created_at, updated_at, data FROM reports WHERE patient_id=$1 AND owner_id=$2', [p.id, req.user.id]),
    q('SELECT id, session_date, data, created_at FROM attendances WHERE patient_id=$1 AND owner_id=$2', [p.id, req.user.id]),
    q('SELECT id, term, status, created_at, updated_at, data FROM goals WHERE patient_id=$1 AND owner_id=$2', [p.id, req.user.id]),
    q('SELECT id, doc_date, created_at, data FROM patient_files WHERE patient_id=$1 AND owner_id=$2', [p.id, req.user.id]),
    q('SELECT id, created_at FROM comparisons WHERE patient_id=$1 AND owner_id=$2', [p.id, req.user.id]),
  ]);
  const items = [];
  for (const r of reports.rows) {
    const d = open(r.data);
    items.push({ type: 'report', id: r.id, date: r.assessment_date || r.created_at.toISOString().slice(0, 10), title: d.title || kindLabel(r.kind), status: r.status, approved_at: r.approved_at });
  }
  for (const s of sessions.rows) {
    const d = open(s.data);
    items.push({ type: 'session', id: s.id, date: s.session_date, title: d.kind === 'nota' ? 'Nota de prontuário' : 'Atendimento', summary: (d.observations_technical || d.observations || d.activities || '').slice(0, 220) });
  }
  for (const g of goals.rows) {
    const d = open(g.data);
    items.push({ type: 'goal', id: g.id, date: g.created_at.toISOString().slice(0, 10), title: `Objetivo (${g.term} prazo)`, summary: d.text, status: g.status });
  }
  for (const f of docs.rows) {
    const d = open(f.data);
    items.push({ type: 'document', id: f.id, date: f.doc_date || f.created_at.toISOString().slice(0, 10), title: d.title || d.filename, summary: d.description });
  }
  for (const c of comps.rows) items.push({ type: 'comparison', id: c.id, date: c.created_at.toISOString().slice(0, 10), title: 'Comparação de avaliações' });
  items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  res.json(items);
}));

// ---------- documentos anteriores do prontuário ----------

patientsRouter.get('/:id/files', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.id);
  const rows = (await q(`SELECT pf.id, pf.file_id, pf.doc_date, pf.created_at, pf.data, f.mime, f.size
                         FROM patient_files pf JOIN files f ON f.id=pf.file_id WHERE pf.patient_id=$1 AND pf.owner_id=$2 ORDER BY pf.doc_date DESC NULLS LAST, pf.created_at DESC`, [p.id, req.user.id])).rows;
  res.json(rows.map((r) => ({ id: r.id, file_id: r.file_id, doc_date: r.doc_date, created_at: r.created_at, mime: r.mime, size: r.size, ...open(r.data) })));
}));

patientsRouter.post('/:id/files', upload.single('file'), ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.id);
  if (!req.file) throw badRequest('Selecione um arquivo.');
  const filename = Buffer.from(req.file.originalname, 'latin1').toString('utf8').replace(/[\\/]+/g, '_').replace(/^\.+/, '').slice(0, 200) || 'arquivo';
  const kind = sniffFile(req.file.buffer, filename)?.kind;
  if (!['pdf', 'image', 'office', 'text'].includes(kind)) throw badRequest('Formato não aceito. Envie PDF, Word, ODT, RTF, TXT ou imagem (JPG, PNG, WEBP, TIFF, HEIC).');
  const f = await saveFile(req.user.id, { filename, mime: req.file.mimetype, buffer: req.file.buffer });
  const meta = { filename, title: String(req.body.title || filename).slice(0, 200), description: String(req.body.description || '').slice(0, 2000) };
  const docDate = /^\d{4}-\d{2}-\d{2}$/.test(req.body.docDate || '') ? req.body.docDate : null;
  const row = await one('INSERT INTO patient_files(owner_id, patient_id, file_id, doc_date, data) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [req.user.id, p.id, f.id, docDate, seal(meta)]);
  await audit(req, 'patient.file_upload', 'patient', p.id, { file: row.id });
  res.status(201).json({ id: row.id, file_id: f.id, ...meta, doc_date: docDate, mime: f.mime, size: f.size });
}));

patientsRouter.delete('/:id/files/:fid', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.id);
  if (!isUuid(req.params.fid)) throw badRequest('Documento inválido.');
  const row = await one('DELETE FROM patient_files WHERE id=$1 AND patient_id=$2 AND owner_id=$3 RETURNING file_id', [req.params.fid, p.id, req.user.id]);
  // Arquivos ligados a questionários (documentos preenchidos e auditados) continuam guardados no histórico do questionário.
  const linked = row && await one('SELECT 1 FROM form_outputs WHERE file_id=$1 OR pdf_file_id=$1 UNION SELECT 1 FROM form_versions WHERE original_file_id=$1 OR blank_file_id=$1 LIMIT 1', [row.file_id]);
  if (row && !linked) await q('DELETE FROM files WHERE id=$1 AND owner_id=$2', [row.file_id, req.user.id]);
  await audit(req, 'patient.file_delete', 'patient', p.id);
  res.json({ ok: true });
}));

// Relatórios do paciente (resumo).
patientsRouter.get('/:id/reports', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.id);
  const rows = (await q('SELECT * FROM reports WHERE patient_id=$1 AND owner_id=$2 ORDER BY coalesce(assessment_date, created_at::date) DESC', [p.id, req.user.id])).rows;
  res.json(rows.map((r) => {
    const m = mapReport(r, { withContent: false });
    return { id: m.id, kind: m.kind, status: m.status, title: m.title, assessment_date: m.assessment_date, created_at: m.created_at, updated_at: m.updated_at, approved_at: m.approved_at, template_id: m.template_id, has_content: !!r.content, imported: !!m.imported, consolidated: !!m.consolidation };
  }));
}));

export const filesRouter = express.Router();
filesRouter.get('/:id', ah(async (req, res) => {
  const f = await getFile(req.user.id, req.params.id);
  await audit(req, 'file.download', 'file', f.id);
  // Só PDF e imagens abrem no navegador; o resto sempre baixa. Nada servido aqui executa script.
  const mime = INLINE_SAFE.test(f.mime || '') || /^(application|font|text\/plain)/.test(f.mime || '') ? f.mime : 'application/octet-stream';
  const inline = req.query.inline && INLINE_SAFE.test(mime);
  res.setHeader('Content-Type', mime || 'application/octet-stream');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
  res.setHeader('Content-Security-Policy', mime === 'application/pdf' ? "default-src 'none'; frame-ancestors 'self'" : "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'self'");
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(f.buffer);
}));
