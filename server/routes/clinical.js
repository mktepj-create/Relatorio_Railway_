// Prontuário: atendimentos, plano terapêutico (objetivos) e comparação entre documentos.
import express from 'express';
import { z } from 'zod';
import { q, one } from '../db/pool.js';
import { seal, open } from '../lib/crypto.js';
import { ah, parse, badRequest, conflict, AppError } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { getPatient, getReport, isUuid } from '../services/repo.js';
import { getSettings } from '../services/settings.js';
import { buildContext, clinicalBlock, loadAttendances, loadGoals, aiSections } from '../services/reportContext.js';
import { makePseudo } from '../ai/pseudonymize.js';
import * as ai from '../ai/tasks.js';
import { memoryBlock } from '../assistant/memory.js';

export const clinicalRouter = express.Router();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

async function aiGuard(userId, patient) {
  const s = await getSettings(userId);
  if (!s.ai.enabled) throw new AppError(403, 'O uso da IA está desativado nas configurações de privacidade.');
  if (s.ai.requireConsent && !patient.consentAi?.granted) throw new AppError(403, 'Esta criança não tem consentimento registrado para uso de IA.');
  return s;
}

// ======================= Atendimentos =======================
const attendanceSchema = z.object({
  session_date: dateStr, duration: z.string().max(40).default(''), activities: z.string().max(10000).default(''),
  observations: z.string().max(20000).default(''), observations_technical: z.string().max(20000).default(''),
  achievements: z.string().max(10000).default(''), difficulties: z.string().max(10000).default(''),
  family_notes: z.string().max(10000).default(''), attended: z.boolean().default(true), kind: z.enum(['atendimento', 'nota']).default('atendimento'),
  goalProgress: z.array(z.object({ goal_id: z.string(), text: z.string().max(2000), progress: z.string().max(60) })).max(40).default([]),
});

clinicalRouter.get('/patients/:pid/attendances', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.pid);
  res.json((await loadAttendances(req.user.id, p.id, req.query.from || null, req.query.to || null)).reverse());
}));

clinicalRouter.post('/patients/:pid/attendances', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.pid);
  const { session_date, ...data } = parse(attendanceSchema, req.body);
  const row = await one('INSERT INTO attendances(owner_id, patient_id, session_date, data) VALUES ($1,$2,$3,$4) RETURNING id, session_date, version',
    [req.user.id, p.id, session_date, seal(data)]);
  await audit(req, 'attendance.create', 'patient', p.id);
  res.status(201).json({ ...row, ...data });
}));

clinicalRouter.put('/attendances/:id', ah(async (req, res) => {
  if (!isUuid(req.params.id)) throw badRequest('Registro inválido.');
  const { session_date, ...data } = parse(attendanceSchema, req.body);
  const row = await one(`UPDATE attendances SET session_date=$3, data=$4, version=version+1, updated_at=now() WHERE id=$1 AND owner_id=$2 RETURNING id, session_date, version, patient_id`,
    [req.params.id, req.user.id, session_date, seal(data)]);
  if (!row) throw new AppError(404, 'Registro não encontrado.');
  await audit(req, 'attendance.update', 'patient', row.patient_id);
  res.json({ ...row, ...data });
}));

clinicalRouter.delete('/attendances/:id', ah(async (req, res) => {
  if (!isUuid(req.params.id)) throw badRequest('Registro inválido.');
  const row = await one('DELETE FROM attendances WHERE id=$1 AND owner_id=$2 RETURNING patient_id', [req.params.id, req.user.id]);
  if (row) await audit(req, 'attendance.delete', 'patient', row.patient_id);
  res.json({ ok: true });
}));

// Organiza a anotação da sessão em texto técnico (proposta para aprovação).
clinicalRouter.post('/patients/:pid/attendances/organize', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.pid);
  const s = await aiGuard(req.user.id, p);
  const { text } = parse(z.object({ text: z.string().trim().min(5).max(20000) }), req.body);
  const out = await ai.rewrite({ userId: req.user.id, mode: 'technical', text, pseudo: makePseudo(p, s) });
  res.json(out);
}));

// ======================= Objetivos =======================
const goalSchema = z.object({
  term: z.enum(['curto', 'medio', 'longo']), status: z.enum(['sugerido', 'ativo', 'atingido', 'parcial', 'suspenso']).default('ativo'),
  text: z.string().trim().min(3).max(3000), domain: z.string().max(200).default(''), measure: z.string().max(2000).default(''),
  functional_link: z.string().max(2000).default(''), strategies: z.array(z.string().max(500)).max(20).default([]),
  target_date: dateStr.or(z.literal('')).default(''), notes: z.array(z.object({ date: z.string().max(10), text: z.string().max(3000) })).max(200).default([]),
  based_on: z.string().max(2000).default(''), source_report_id: z.string().nullable().optional(), version: z.number().optional(),
});

clinicalRouter.get('/patients/:pid/goals', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.pid);
  res.json(await loadGoals(req.user.id, p.id, { includeSuggested: true }));
}));

clinicalRouter.post('/patients/:pid/goals', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.pid);
  const { term, status, source_report_id, version, ...data } = parse(goalSchema, req.body);
  const src = isUuid(source_report_id) ? (await getReport(req.user.id, source_report_id)).id : null;
  const row = await one('INSERT INTO goals(owner_id, patient_id, term, status, source_report_id, data) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
    [req.user.id, p.id, term, status, src, seal(data)]);
  await audit(req, 'goal.create', 'patient', p.id, { status });
  res.status(201).json({ id: row.id, term, status, version: row.version, created_at: row.created_at, ...data });
}));

clinicalRouter.put('/goals/:id', ah(async (req, res) => {
  if (!isUuid(req.params.id)) throw badRequest('Objetivo inválido.');
  const { term, status, source_report_id, version, ...data } = parse(goalSchema, req.body);
  const row = await one(`UPDATE goals SET term=$3, status=$4, data=$5, version=version+1, updated_at=now() WHERE id=$1 AND owner_id=$2 ${version ? 'AND version=$6' : ''} RETURNING *`,
    version ? [req.params.id, req.user.id, term, status, seal(data), version] : [req.params.id, req.user.id, term, status, seal(data)]);
  if (!row) throw conflict('Este objetivo foi alterado em outra janela. Recarregue a página.');
  await audit(req, 'goal.update', 'patient', row.patient_id, { status });
  res.json({ id: row.id, term, status, version: row.version, created_at: row.created_at, updated_at: row.updated_at, ...data });
}));

clinicalRouter.delete('/goals/:id', ah(async (req, res) => {
  if (!isUuid(req.params.id)) throw badRequest('Objetivo inválido.');
  const row = await one('DELETE FROM goals WHERE id=$1 AND owner_id=$2 RETURNING patient_id', [req.params.id, req.user.id]);
  if (row) await audit(req, 'goal.delete', 'patient', row.patient_id);
  res.json({ ok: true });
}));

// Sugestões da IA ficam como "sugerido" até a terapeuta aprovar.
clinicalRouter.post('/patients/:pid/goals/suggest', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.pid);
  await aiGuard(req.user.id, p);
  const body = parse(z.object({ report_id: z.string(), focus: z.string().max(1000).optional() }), req.body);
  const report = await getReport(req.user.id, body.report_id);
  if (report.patient_id !== p.id) throw badRequest('O relatório deve ser da mesma criança.');
  const ctx = await buildContext(req.user.id, report);
  const existing = await loadGoals(req.user.id, p.id);
  let block = clinicalBlock(ctx, report, { includeReference: false });
  if (report.content?.sections?.length) block += `\n<dados_clinicos>\n# Texto do documento\n${aiSections(report.content.sections).map((s) => `## ${s.title}\n${ctx.pseudo.encode(s.content || '')}`).join('\n')}\n</dados_clinicos>`;
  const out = await ai.suggestGoals({ userId: req.user.id, prefs: (await memoryBlock(req.user.id)).text, block, existingGoals: existing, focus: body.focus, pseudo: ctx.pseudo });
  const created = [];
  for (const g of out.goals) {
    const data = { text: g.text, domain: g.domain, measure: g.measure, functional_link: g.functional_link, strategies: g.strategies, based_on: g.based_on, target_date: '', notes: [] };
    const row = await one(`INSERT INTO goals(owner_id, patient_id, term, status, source_report_id, data) VALUES ($1,$2,$3,'sugerido',$4,$5) RETURNING id, version, created_at`,
      [req.user.id, p.id, g.term, report.id, seal(data)]);
    created.push({ id: row.id, term: g.term, status: 'sugerido', version: row.version, created_at: row.created_at, ...data });
  }
  await audit(req, 'goal.suggest', 'patient', p.id, { count: created.length });
  res.json({ rationale: out.rationale, goals: created });
}));

// ======================= Comparação =======================
clinicalRouter.get('/patients/:pid/comparisons', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.pid);
  const rows = (await q('SELECT * FROM comparisons WHERE patient_id=$1 AND owner_id=$2 ORDER BY created_at DESC', [p.id, req.user.id])).rows;
  res.json(rows.map((r) => ({ id: r.id, report_a: r.report_a, report_b: r.report_b, created_at: r.created_at, ...open(r.data) })));
}));

clinicalRouter.post('/patients/:pid/comparisons', ah(async (req, res) => {
  const p = await getPatient(req.user.id, req.params.pid);
  const s = await aiGuard(req.user.id, p);
  const body = parse(z.object({ report_a: z.string(), report_b: z.string() }), req.body);
  if (body.report_a === body.report_b) throw badRequest('Escolha dois documentos diferentes.');
  let [a, b] = await Promise.all([getReport(req.user.id, body.report_a), getReport(req.user.id, body.report_b)]);
  if (a.patient_id !== p.id || b.patient_id !== p.id) throw badRequest('Os documentos devem ser da mesma criança.');
  if (!a.content?.sections?.length || !b.content?.sections?.length) throw badRequest('Os dois documentos precisam ter texto gerado ou escrito.');
  if (String(a.assessment_date) > String(b.assessment_date)) [a, b] = [b, a];
  const result = await ai.compare({ userId: req.user.id, older: a, newer: b, pseudo: makePseudo(p, s) });
  const data = { result, older: { id: a.id, kind: a.kind, date: a.assessment_date, title: a.title }, newer: { id: b.id, kind: b.kind, date: b.assessment_date, title: b.title } };
  const row = await one('INSERT INTO comparisons(owner_id, patient_id, report_a, report_b, data) VALUES ($1,$2,$3,$4,$5) RETURNING id, created_at', [req.user.id, p.id, a.id, b.id, seal(data)]);
  await audit(req, 'comparison.create', 'patient', p.id);
  res.status(201).json({ id: row.id, created_at: row.created_at, report_a: a.id, report_b: b.id, ...data });
}));

clinicalRouter.delete('/comparisons/:id', ah(async (req, res) => {
  if (!isUuid(req.params.id)) throw badRequest('Comparação inválida.');
  await q('DELETE FROM comparisons WHERE id=$1 AND owner_id=$2', [req.params.id, req.user.id]);
  res.json({ ok: true });
}));
