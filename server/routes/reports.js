import express from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { q, one, tx } from '../db/pool.js';
import { seal, open } from '../lib/crypto.js';
import { ah, parse, badRequest, conflict, AppError, log } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { getReport, getPatient, getTemplate, mapReport, isUuid } from '../services/repo.js';
import { getSettings } from '../services/settings.js';
import { buildContext, clinicalBlock, loadGoals, aiSections } from '../services/reportContext.js';
import { loadQuestionnaires } from '../services/forms/reportInput.js';
import { deterministicChecks, missingImportant } from '../services/reportChecks.js';
import { buildDocx, identificationText, orderedSections, fileSafe, DEFAULT_ID_FIELDS } from '../services/documentModel.js';
import { docxToPdf, pdfToPngs } from '../services/pdf.js';
import { ensureUserFonts } from '../services/fonts.js';
import * as ai from '../ai/tasks.js';
import { memoryBlock } from '../assistant/memory.js';
import { onApproved } from '../assistant/learning.js';
import { DEFAULT_STEPS, STEP_ORDER, REPORT_KINDS, fieldByKey, kindLabel, SOURCES, assessmentToText } from '../../shared/schema.js';
import { loadSources, sourceSummary, sourcesHash, consolidationChecks, decodeForDisplay } from '../services/consolidation.js';

export const reportsRouter = express.Router();
const KINDS = REPORT_KINDS.map((k) => k.v);
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// ---------------- helpers de persistência (leitura-alteração-escrita com trava) ----------------
async function mutateReport(userId, id, fn) {
  return tx(async (c) => {
    const row = (await c.query('SELECT * FROM reports WHERE id=$1 AND owner_id=$2 FOR UPDATE', [id, userId])).rows[0];
    if (!row) throw new AppError(404, 'Relatório não encontrado.');
    const data = open(row.data);
    const content = row.content ? open(row.content) : null;
    const res = await fn({ row, data, content });
    const sets = ['data=$3', 'version=version+1', 'updated_at=now()'];
    const params = [id, userId, seal(res?.data ?? data)];
    if (res?.content !== undefined) { params.push(seal(res.content)); sets.push(`content=$${params.length}`, 'content_version=content_version+1'); }
    for (const [col, val] of Object.entries(res?.columns || {})) { params.push(val); sets.push(`${col}=$${params.length}`); }
    const updated = (await c.query(`UPDATE reports SET ${sets.join(', ')} WHERE id=$1 AND owner_id=$2 RETURNING *`, params)).rows[0];
    if (res?.snapshot && res.content) {
      const { n } = (await c.query('SELECT coalesce(max(version_no),0)+1 n FROM report_versions WHERE report_id=$1', [id])).rows[0];
      await c.query('INSERT INTO report_versions(report_id, version_no, reason, content, created_by) VALUES ($1,$2,$3,$4,$5)', [id, n, res.snapshot, seal(res.content), userId]);
    }
    return mapReport(updated);
  });
}

const assertEditable = (row) => {
  if (row.status === 'aprovado') throw conflict('Este relatório está aprovado. Para alterá-lo, use "Reabrir para edição" (a versão aprovada fica preservada no histórico).');
};

const publicReport = (r) => r;

// ---------------- listagem e criação ----------------
reportsRouter.get('/', ah(async (req, res) => {
  const status = ['rascunho', 'em_revisao', 'aprovado'].includes(req.query.status) ? req.query.status : null;
  const rows = (await q(`SELECT r.id, r.kind, r.status, r.assessment_date, r.created_at, r.updated_at, r.approved_at, r.patient_id, r.data, p.data pdata, p.status pstatus
    FROM reports r JOIN patients p ON p.id=r.patient_id AND p.owner_id=r.owner_id WHERE r.owner_id=$1 ${status ? 'AND r.status=$2' : ''} ORDER BY r.updated_at DESC LIMIT 300`,
  status ? [req.user.id, status] : [req.user.id])).rows;
  res.json(rows.map((r) => {
    const d = open(r.data); const p = open(r.pdata);
    return { id: r.id, kind: r.kind, status: r.status, assessment_date: r.assessment_date, created_at: r.created_at, updated_at: r.updated_at, approved_at: r.approved_at,
      title: d.title, patient_id: r.patient_id, patient_name: p.name || p.identifier, progress: d.progress ?? null, consolidated: !!d.consolidation, imported: !!d.imported };
  }));
}));

reportsRouter.post('/', ah(async (req, res) => {
  const body = parse(z.object({
    patient_id: z.string(), kind: z.enum(KINDS), template_id: z.string().nullable().optional(),
    assessment_date: dateStr.optional(), reference_report_id: z.string().nullable().optional(),
    steps: z.array(z.enum(STEP_ORDER)).optional(), title: z.string().max(200).optional(),
  }), req.body);
  const patient = await getPatient(req.user.id, body.patient_id);
  let templateId = body.template_id || null;
  if (templateId) await getTemplate(req.user.id, templateId);
  else {
    const t = await one(`SELECT id FROM templates WHERE owner_id=$1 AND kind=$2 AND status='pronto' ORDER BY is_default DESC, created_at DESC LIMIT 1`, [req.user.id, body.kind]);
    templateId = t?.id || null;
  }
  let refId = body.reference_report_id || null;
  if (refId) { const ref = await getReport(req.user.id, refId); if (ref.patient_id !== patient.id) throw badRequest('O documento de referência deve ser da mesma criança.'); }
  else if (['reavaliacao', 'evolucao'].includes(body.kind)) {
    const r = await one(`SELECT id FROM reports WHERE patient_id=$1 AND owner_id=$2 AND status='aprovado' ORDER BY coalesce(assessment_date, created_at::date) DESC LIMIT 1`, [patient.id, req.user.id]);
    refId = r?.id || null;
  }
  const steps = body.steps?.length ? STEP_ORDER.filter((s) => body.steps.includes(s)) : DEFAULT_STEPS[body.kind];
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  const values = {};
  if (steps.includes('periodo')) {
    const ref = refId ? await one('SELECT assessment_date FROM reports WHERE id=$1', [refId]) : null;
    if (ref?.assessment_date) values['periodo.inicio'] = ref.assessment_date;
    values['periodo.fim'] = body.assessment_date || today;
    if (patient.frequency) values['periodo.frequencia'] = patient.frequency;
  }
  if (steps.includes('objetivos')) {
    // Lista os objetivos vigentes apenas como itens a avaliar — sem andamento preenchido.
    const goals = await loadGoals(req.user.id, patient.id);
    values['objetivos.progresso'] = goals.filter((g) => ['ativo', 'parcial'].includes(g.status)).map((g) => ({ goal_id: g.id, term: g.term, text: g.text, status: '', obs: '' }));
  }
  const data = { title: body.title || `${kindLabel(body.kind)} — ${patient.name || patient.identifier}`, steps, values, analysis: null, review: null };
  const row = await one(`INSERT INTO reports(owner_id, patient_id, template_id, reference_report_id, kind, assessment_date, data) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [req.user.id, patient.id, templateId, refId, body.kind, body.assessment_date || today, seal(data)]);
  await audit(req, 'report.create', 'report', row.id, { kind: body.kind });
  res.status(201).json(mapReport(row));
}));

reportsRouter.get('/:id', ah(async (req, res) => {
  const r = await getReport(req.user.id, req.params.id);
  const patient = await getPatient(req.user.id, r.patient_id);
  const template = r.template_id ? await getTemplate(req.user.id, r.template_id).catch(() => null) : null;
  let reference = null;
  if (r.reference_report_id) {
    const ref = await getReport(req.user.id, r.reference_report_id).catch(() => null);
    if (ref) reference = { id: ref.id, kind: ref.kind, assessment_date: ref.assessment_date, status: ref.status, title: ref.title, values: ref.values || {} };
  }
  const { n: versions } = await one('SELECT count(*)::int n FROM report_versions WHERE report_id=$1', [r.id]);
  let consolidated = null;
  if (r.consolidation) {
    const all = await loadSources(req.user.id, r.id, { full: true });
    consolidated = {
      sources: all.map(sourceSummary),
      stale: !!r.consolidation.at && r.consolidation.sources_hash !== sourcesHash(all),
      consolidation: r.consolidation.at ? decodeForDisplay(patient, await getSettings(req.user.id), r.consolidation) : null,
    };
  }
  res.json({
    ...publicReport(r),
    ...(consolidated ? { consolidation: consolidated.consolidation, sources: consolidated.sources, consolidation_stale: consolidated.stale, consolidated: true } : {}),
    missing: missingImportant(r.values || {}, r.steps || []),
    patient: { id: patient.id, name: patient.name, identifier: patient.identifier, birthDate: patient.birthDate, diagnosis: patient.diagnosis, guardians: patient.guardians, consentAi: patient.consentAi },
    template: template ? { id: template.id, name: template.name, kind: template.kind, status: template.status, source_type: template.source_type, structure: template.structure, formatting: template.formatting ? { unmatched: template.formatting.unmatched } : null } : null,
    reference, versions,
    questionnaires: (await loadQuestionnaires(req.user.id, patient.id).catch(() => [])).map((f) => ({ response_id: f.response_id, name: f.name, recipient: f.recipient, relation: f.relation, submitted_at: f.submitted_at, answered: f.items.length, total: f.total })),
  });
}));

reportsRouter.delete('/:id', ah(async (req, res) => {
  const r = await getReport(req.user.id, req.params.id);
  if (r.status === 'aprovado' && req.body?.confirm !== 'EXCLUIR') throw badRequest('Relatório aprovado: para excluir, digite EXCLUIR na confirmação.');
  await q('DELETE FROM reports WHERE id=$1 AND owner_id=$2', [r.id, req.user.id]);
  await audit(req, 'report.delete', 'report', r.id, { status: r.status });
  res.json({ ok: true });
}));

// ---------------- formulário (salvamento automático) ----------------
reportsRouter.patch('/:id/values', ah(async (req, res) => {
  const body = parse(z.object({ set: z.record(z.string(), z.any()), progress: z.number().min(0).max(100).optional() }), req.body);
  const r = await mutateReport(req.user.id, req.params.id, ({ row, data }) => {
    assertEditable(row);
    data.values = { ...(data.values || {}) };
    for (const [k, v] of Object.entries(body.set)) {
      if (k.length > 120) continue;
      if (v === null || v === undefined || v === '') delete data.values[k]; else data.values[k] = v;
    }
    if (body.progress != null) data.progress = body.progress;
    data.values_updated_at = new Date().toISOString();
    return { data };
  });
  res.json({ version: r.version, updated_at: r.updated_at, missing: missingImportant(r.values || {}, r.steps || []) });
}));

reportsRouter.put('/:id/meta', ah(async (req, res) => {
  const body = parse(z.object({
    title: z.string().trim().max(200).optional(), steps: z.array(z.enum(STEP_ORDER)).min(1).optional(),
    assessment_date: dateStr.optional(), template_id: z.string().nullable().optional(), reference_report_id: z.string().nullable().optional(),
  }), req.body);
  if (body.template_id) await getTemplate(req.user.id, body.template_id);
  if (body.reference_report_id) await getReport(req.user.id, body.reference_report_id);
  const r = await mutateReport(req.user.id, req.params.id, ({ row, data }) => {
    assertEditable(row);
    if (body.title) data.title = body.title;
    if (body.steps) data.steps = STEP_ORDER.filter((s) => body.steps.includes(s));
    const columns = {};
    if (body.assessment_date) columns.assessment_date = body.assessment_date;
    if (body.template_id !== undefined) columns.template_id = body.template_id;
    if (body.reference_report_id !== undefined) columns.reference_report_id = body.reference_report_id;
    return { data, columns };
  });
  await audit(req, 'report.meta_update', 'report', r.id);
  res.json(r);
}));

// ---------------- conteúdo do documento (edição direta) ----------------
const sectionSchema = z.object({ key: z.string().max(60), title: z.string().max(300), level: z.number().int().min(1).max(2).default(1), type: z.string().max(30).default('texto'), content: z.string().max(60000).default(''), hidden: z.boolean().optional() });

reportsRouter.put('/:id/content', ah(async (req, res) => {
  const body = parse(z.object({ content_version: z.number().int(), title: z.string().max(300).optional(), sections: z.array(sectionSchema).max(80), snapshot: z.string().max(120).optional() }), req.body);
  const r = await mutateReport(req.user.id, req.params.id, ({ row, data, content }) => {
    assertEditable(row);
    if (row.content_version !== body.content_version) throw conflict('O texto foi alterado em outra janela ou por outra ação. Recarregue para ver a versão atual (sua versão local foi mantida como rascunho no navegador).', { current_version: row.content_version });
    const next = { ...(content || {}), title: body.title ?? content?.title, sections: body.sections, edited_at: new Date().toISOString() };
    return { data, content: next, snapshot: body.snapshot || null };
  });
  if (body.snapshot) await audit(req, 'report.version_saved', 'report', r.id);
  res.json({ content_version: r.content_version, updated_at: r.updated_at, content: r.content });
}));

reportsRouter.get('/:id/versions', ah(async (req, res) => {
  const r = await getReport(req.user.id, req.params.id);
  const rows = (await q('SELECT v.version_no, v.reason, v.created_at, u.name author FROM report_versions v LEFT JOIN users u ON u.id=v.created_by WHERE report_id=$1 ORDER BY version_no DESC', [r.id])).rows;
  res.json(rows);
}));

reportsRouter.get('/:id/versions/:no', ah(async (req, res) => {
  const r = await getReport(req.user.id, req.params.id);
  const v = await one('SELECT * FROM report_versions WHERE report_id=$1 AND version_no=$2', [r.id, Number(req.params.no)]);
  if (!v) throw new AppError(404, 'Versão não encontrada.');
  res.json({ version_no: v.version_no, reason: v.reason, created_at: v.created_at, content: open(v.content) });
}));

reportsRouter.post('/:id/versions/:no/restore', ah(async (req, res) => {
  const r0 = await getReport(req.user.id, req.params.id);
  const v = await one('SELECT * FROM report_versions WHERE report_id=$1 AND version_no=$2', [r0.id, Number(req.params.no)]);
  if (!v) throw new AppError(404, 'Versão não encontrada.');
  const restored = open(v.content);
  const r = await mutateReport(req.user.id, r0.id, ({ row, data, content }) => {
    assertEditable(row);
    return { data, content: restored, snapshot: `Restauração da versão ${v.version_no}` };
  });
  await audit(req, 'report.version_restored', 'report', r.id, { version: v.version_no });
  res.json(r);
}));

// ---------------- conversa com a IA ----------------
async function aiAllowed(userId, patient) {
  const settings = await getSettings(userId);
  if (!settings.ai.enabled) throw new AppError(403, 'O uso da IA está desativado nas configurações de privacidade.');
  if (settings.ai.requireConsent && !patient.consentAi?.granted) throw new AppError(403, 'Esta criança não tem consentimento registrado para uso de IA. Registre no cadastro ou desative a exigência nas configurações.');
}

reportsRouter.get('/:id/chat', ah(async (req, res) => {
  const r = await getReport(req.user.id, req.params.id);
  const rows = (await q('SELECT id, role, data, created_at FROM chat_messages WHERE report_id=$1 ORDER BY created_at', [r.id])).rows;
  res.json(rows.map((m) => { const { raw, ...d } = open(m.data); return { id: m.id, role: m.role, created_at: m.created_at, ...d }; }));
}));

reportsRouter.delete('/:id/chat', ah(async (req, res) => {
  const r = await getReport(req.user.id, req.params.id);
  await q('DELETE FROM chat_messages WHERE report_id=$1', [r.id]);
  res.json({ ok: true });
}));

reportsRouter.post('/:id/chat', ah(async (req, res) => {
  const { message } = parse(z.object({ message: z.string().trim().min(1).max(8000) }), req.body);
  const report = await getReport(req.user.id, req.params.id);
  assertEditable(report);
  const ctx = await buildContext(req.user.id, report);
  await aiAllowed(req.user.id, ctx.patient);
  const history = (await q('SELECT role, data FROM chat_messages WHERE report_id=$1 ORDER BY created_at DESC LIMIT 12', [report.id])).rows.reverse().map((m) => ({ role: m.role, ...open(m.data) }));
  const userMsg = await one('INSERT INTO chat_messages(report_id, role, data) VALUES ($1,$2,$3) RETURNING id, created_at', [report.id, 'user', seal({ text: message })]);
  const block = clinicalBlock(ctx, report, { includeAnalysis: false, includeReference: false });
  const out = await ai.chat({ userId: req.user.id, prefs: (await memoryBlock(req.user.id)).text, block, steps: report.steps, history, message, pseudo: ctx.pseudo });
  const proposals = out.proposals.map((p, i) => ({ ...p, id: `p${i + 1}`, state: 'pendente' }));
  const asst = { text: out.reply, raw: out.raw_reply, domains: out.domains, questions: out.questions, proposals };
  const m = await one('INSERT INTO chat_messages(report_id, role, data) VALUES ($1,$2,$3) RETURNING id, created_at', [report.id, 'assistant', seal(asst)]);
  const { raw, ...pub } = asst;
  res.json({ user: { id: userMsg.id, role: 'user', text: message, created_at: userMsg.created_at }, assistant: { id: m.id, role: 'assistant', created_at: m.created_at, ...pub } });
}));

export function applyProposal(values, p, edited) {
  const f = fieldByKey(p.field_key);
  if (!f) throw badRequest('Campo inexistente.');
  const v = { ...values };
  const note = [];
  if (f.type === 'text' || f.type === 'line') {
    const text = (edited ?? p.text).trim();
    if (!text) throw badRequest('Texto vazio.');
    v[f.key] = p.mode === 'replace' || !v[f.key] ? text : `${v[f.key]}\n${text}`;
  } else if (f.type === 'select') {
    if (!p.options?.[0] || !f.options.includes(p.options[0])) throw badRequest('Opção inválida.');
    v[f.key] = p.options[0];
  } else {
    const cur = Array.isArray(v[f.key]) ? v[f.key] : [];
    v[f.key] = [...new Set([...cur, ...(p.options || [])])];
  }
  // Fonte da informação registrada no grupo.
  const srcField = f.group?.fields?.find((x) => x.type === 'sources');
  if (srcField && p.source && SOURCES.some((s) => s.v === p.source)) {
    const cur = Array.isArray(v[srcField.key]) ? v[srcField.key] : [];
    if (!cur.includes(p.source)) v[srcField.key] = [...cur, p.source];
  }
  // Se o grupo ainda não tinha situação definida, marca como "avaliado parcialmente" para exibir os campos.
  if (f.group?.statusKey && f.key !== f.group.statusKey && !v[f.group.statusKey]) {
    const statusField = f.group.fields.find((x) => x.key === f.group.statusKey);
    const partial = statusField.options.includes('Avaliado parcialmente') ? 'Avaliado parcialmente' : null;
    if (partial) { v[f.group.statusKey] = partial; note.push(`"${f.groupLabel}" marcado como "Avaliado parcialmente" — ajuste se necessário.`); }
  }
  return { values: v, note };
}

reportsRouter.post('/:id/chat/:mid/proposals/:pid', ah(async (req, res) => {
  const body = parse(z.object({ action: z.enum(['apply', 'discard']), text: z.string().max(20000).optional() }), req.body);
  if (!isUuid(req.params.mid)) throw badRequest('Mensagem inválida.');
  const report = await getReport(req.user.id, req.params.id);
  const msg = await one('SELECT * FROM chat_messages WHERE id=$1 AND report_id=$2 AND role=$3', [req.params.mid, report.id, 'assistant']);
  if (!msg) throw new AppError(404, 'Mensagem não encontrada.');
  const data = open(msg.data);
  const p = data.proposals?.find((x) => x.id === req.params.pid);
  if (!p) throw new AppError(404, 'Sugestão não encontrada.');
  if (p.state !== 'pendente') throw conflict('Esta sugestão já foi tratada.');
  let notes = [];
  let updated = null;
  if (body.action === 'apply') {
    updated = await mutateReport(req.user.id, report.id, ({ row, data: rd }) => {
      assertEditable(row);
      const out = applyProposal(rd.values || {}, p, body.text);
      rd.values = out.values; notes = out.note;
      return { data: rd };
    });
    p.state = 'aplicada';
    if (body.text) p.text = body.text;
  } else p.state = 'descartada';
  await q('UPDATE chat_messages SET data=$2 WHERE id=$1', [msg.id, seal(data)]);
  res.json({ proposal: p, values: updated?.values, notes, missing: updated ? missingImportant(updated.values || {}, updated.steps || []) : undefined });
}));

// ---------------- motor de inteligência clínica ----------------
reportsRouter.post('/:id/analyze', ah(async (req, res) => {
  const report = await getReport(req.user.id, req.params.id);
  const ctx = await buildContext(req.user.id, report);
  await aiAllowed(req.user.id, ctx.patient);
  const block = clinicalBlock(ctx, { ...report, analysis: null }, { includeAnalysis: false });
  const result = await ai.analyze({ userId: req.user.id, prefs: (await memoryBlock(req.user.id)).text, block, steps: report.steps, pseudo: ctx.pseudo });
  const r = await mutateReport(req.user.id, report.id, ({ data }) => {
    data.analysis = { result, at: new Date().toISOString(), confirmed: [], rejected: [], answers: data.analysis?.answers || [] };
    return { data };
  });
  await audit(req, 'report.analyze', 'report', r.id);
  res.json(r.analysis);
}));

reportsRouter.post('/:id/analysis/relation', ah(async (req, res) => {
  const body = parse(z.object({ relation_id: z.string().max(20), decision: z.enum(['confirmar', 'rejeitar', 'limpar']) }), req.body);
  const r = await mutateReport(req.user.id, req.params.id, ({ row, data }) => {
    assertEditable(row);
    if (!data.analysis) throw badRequest('Execute a análise primeiro.');
    const a = data.analysis;
    a.confirmed = (a.confirmed || []).filter((x) => x !== body.relation_id);
    a.rejected = (a.rejected || []).filter((x) => x !== body.relation_id);
    if (body.decision === 'confirmar') a.confirmed.push(body.relation_id);
    if (body.decision === 'rejeitar') a.rejected.push(body.relation_id);
    return { data };
  });
  res.json(r.analysis);
}));

reportsRouter.post('/:id/analysis/answer', ah(async (req, res) => {
  const body = parse(z.object({ question_id: z.string().max(20), question: z.string().max(2000), answer: z.string().trim().min(1).max(8000), target_field: z.string().max(120).optional(), source: z.string().max(10).optional() }), req.body);
  const r = await mutateReport(req.user.id, req.params.id, ({ row, data }) => {
    assertEditable(row);
    data.analysis = data.analysis || { result: null, confirmed: [], rejected: [], answers: [] };
    data.analysis.answers = [...(data.analysis.answers || []).filter((a) => a.question_id !== body.question_id), { question_id: body.question_id, question: body.question, answer: body.answer, at: new Date().toISOString() }];
    // Registra também no campo indicado, se existir (com a fonte informada).
    const f = body.target_field ? fieldByKey(body.target_field) : null;
    if (f && (f.type === 'text' || f.type === 'line')) {
      const out = applyProposal(data.values || {}, { field_key: f.key, mode: 'append', text: body.answer, source: body.source }, body.answer);
      data.values = out.values;
    }
    return { data };
  });
  res.json({ analysis: r.analysis, values: r.values, missing: missingImportant(r.values || {}, r.steps || []) });
}));

// ---------------- transformação em texto técnico / reescrita ----------------
reportsRouter.post('/:id/rewrite', ah(async (req, res) => {
  const body = parse(z.object({ mode: z.enum(['technical', 'passage', 'section']), text: z.string().max(40000).default(''), instruction: z.string().max(2000).optional(), section_key: z.string().max(60).optional(), action: z.string().max(40).optional() }), req.body);
  const report = await getReport(req.user.id, req.params.id);
  const ctx = await buildContext(req.user.id, report);
  await aiAllowed(req.user.id, ctx.patient);
  const tplSec = ctx.template?.structure?.sections?.find((s) => s.key === body.section_key);
  const curSec = report.content?.sections?.find((s) => s.key === body.section_key);
  const style = ctx.template?.structure?.style;
  const out = await ai.rewrite({
    userId: req.user.id, prefs: (await memoryBlock(req.user.id)).text, mode: body.mode, text: body.mode === 'section' ? (curSec?.content || '') : body.text, instruction: body.instruction,
    block: body.mode === 'technical' ? null : clinicalBlock(ctx, report),
    sectionTitle: curSec?.title || tplSec?.title, sectionPurpose: tplSec ? `${tplSec.purpose}; ${tplSec.expected_content}` : '',
    styleHint: style ? `${style.person}; ${style.verb_tense}; ${style.tone}` : '', pseudo: ctx.pseudo, action: body.action || '',
  });
  res.json(out);
}));

// ---------------- geração do relatório (streaming SSE) ----------------
reportsRouter.post('/:id/generate', ah(async (req, res) => {
  const body = parse(z.object({ instruction: z.string().max(2000).optional() }), req.body || {});
  const report = await getReport(req.user.id, req.params.id);
  assertEditable(report);
  const ctx = await buildContext(req.user.id, report);
  await aiAllowed(req.user.id, ctx.patient);
  if (report.consolidation) {
    const all = await loadSources(req.user.id, report.id, { full: true });
    if (!all.length) throw badRequest('Adicione os documentos da criança na etapa "Documentos" antes de gerar o relatório consolidado.');
    if (all.some((x) => x.status === 'processando')) throw conflict('Ainda há documentos em leitura. Aguarde terminar.');
    if (!report.consolidation.at) throw conflict('Consolide as informações dos documentos antes de gerar o relatório (etapa "Documentos").');
    if (report.consolidation.sources_hash !== sourcesHash(all)) throw conflict('Os documentos mudaram desde a última consolidação. Consolide novamente antes de gerar.');
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const send = (event, payload) => res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  const ctrl = new AbortController();
  let finished = false;
  res.on('close', () => { if (!finished) ctrl.abort(); });
  const beat = setInterval(() => res.write(': ping\n\n'), 15000);
  try {
    send('status', { message: 'Organizando os dados clínicos…' });
    const block = clinicalBlock(ctx, report);
    const prefs = await memoryBlock(req.user.id);
    let buffered = '';
    const out = await ai.generate({
      userId: req.user.id, prefs: prefs.text, block, template: ctx.template, report, extraInstruction: body.instruction, signal: ctrl.signal,
      onText: (d) => { buffered += d; if (buffered.length > 120 || d.includes('\n')) { send('delta', { text: ctx.pseudo.decode(buffered) }); buffered = ''; } },
    });
    if (buffered) send('delta', { text: ctx.pseudo.decode(buffered) });
    const parsed = ai.parseGenerated(out.text);
    const pending = parsed.pending.map(ctx.pseudo.decode);
    if (out.truncated) pending.unshift('A geração foi interrompida por limite de tamanho; revise as últimas seções e gere novamente as que estiverem incompletas.');
    const base = orderedSections(ctx.template, null, report.kind);
    const sections = base.map((s) => {
      if (s.type === 'identificacao') {
        const fields = ctx.template?.structure?.sections?.find((x) => x.key === s.key)?.identification_fields;
        const id = identificationText(fields?.length ? fields : DEFAULT_ID_FIELDS, ctx.patient, report, ctx.settings);
        pending.push(...id.pending);
        return { ...s, content: id.text };
      }
      const text = parsed.sections[s.key];
      if (text == null) { if (s.type !== 'assinatura') pending.push(`A seção "${s.title}" não foi gerada; gere novamente esta seção ou escreva o texto.`); return { ...s, content: '' }; }
      return { ...s, content: ctx.pseudo.decode(text) };
    });
    const content = { title: ctx.template?.structure?.document_title || kindLabel(report.kind).toUpperCase(), sections, pending, generated_at: new Date().toISOString(), memory_ids: prefs.ids };
    const r = await mutateReport(req.user.id, report.id, ({ data }) => {
      data.review = null;
      return { data, content, snapshot: report.content ? 'Nova geração do relatório' : 'Primeira geração do relatório' };
    });
    await audit(req, 'report.generate', 'report', r.id);
    finished = true;
    send('done', { content: r.content, content_version: r.content_version });
  } catch (e) {
    finished = true;
    if (!(e instanceof AppError)) log('error', 'generate failed', { error: e.message });
    send('error', { error: e instanceof AppError ? e.message : 'Falha ao gerar o relatório. Seus dados continuam salvos; tente novamente.' });
  } finally {
    clearInterval(beat);
    res.end();
  }
}));

// ---------------- revisão inteligente ----------------
reportsRouter.post('/:id/review', ah(async (req, res) => {
  const report = await getReport(req.user.id, req.params.id);
  assertEditable(report);
  const ctx = await buildContext(req.user.id, report);
  const det = deterministicChecks({ report, template: ctx.template });
  if (report.consolidation) {
    const all = await loadSources(req.user.id, report.id, { full: true });
    const corpus = [
      ...all.map((x) => (x.lines || []).join('\n')),
      assessmentToText(report.values || {}, report.steps || [], { attendances: ctx.attendances || [] }),
      ctx.patient.frequency || '', ctx.patient.diagnosis || '', ctx.age?.text || '',
    ].join('\n');
    det.push(...consolidationChecks({ report, sources: all, corpus }));
  }
  let aiOut = { overall: '', issues: [] };
  let aiError = null;
  if (report.content?.sections?.length) {
    try {
      await aiAllowed(req.user.id, ctx.patient);
      aiOut = await ai.review({ userId: req.user.id, prefs: (await memoryBlock(req.user.id)).text, block: clinicalBlock(ctx, report, { includeReference: false }), template: ctx.template, sections: aiSections(report.content.sections), pseudo: ctx.pseudo, consolidated: !!report.consolidation });
    } catch (e) { aiError = e.message; }
  }
  const issues = [...aiOut.issues.map((i) => ({ ...i, origin: 'ia' })), ...det].map((i) => ({ ...i, id: crypto.randomUUID().slice(0, 8), state: 'aberto' }));
  const pendings = (report.content?.pending || []).map((p) => ({ id: crypto.randomUUID().slice(0, 8), origin: 'geracao', category: 'requer_confirmacao', severity: 'média', section_key: '', excerpt: '', problem: p, suggestion: 'Confirme ou complemente a informação.', replacement: '', state: 'aberto' }));
  const r = await mutateReport(req.user.id, report.id, ({ data }) => {
    data.review = { at: new Date().toISOString(), overall: aiOut.overall, ai_error: aiError, issues: [...issues, ...pendings] };
    return { data, columns: { status: 'em_revisao' } };
  });
  await audit(req, 'report.review', 'report', r.id, { issues: r.review.issues.length });
  res.json({ review: r.review, status: r.status });
}));

reportsRouter.post('/:id/review/:iid', ah(async (req, res) => {
  const body = parse(z.object({ action: z.enum(['apply', 'resolve', 'ignore', 'reopen']) }), req.body);
  const r = await mutateReport(req.user.id, req.params.id, ({ row, data, content }) => {
    assertEditable(row);
    const issue = data.review?.issues?.find((i) => i.id === req.params.iid);
    if (!issue) throw new AppError(404, 'Alerta não encontrado.');
    if (body.action === 'apply') {
      if (!issue.excerpt || !issue.replacement) throw badRequest('Este alerta não tem substituição automática; edite o texto manualmente.');
      const sec = content?.sections?.find((s) => s.key === issue.section_key && s.content?.includes(issue.excerpt)) || content?.sections?.find((s) => s.content?.includes(issue.excerpt));
      if (!sec) throw conflict('O trecho indicado não foi encontrado (o texto pode ter sido editado). Corrija manualmente.');
      sec.content = sec.content.replace(issue.excerpt, issue.replacement);
      issue.state = 'aplicado';
      return { data, content, snapshot: null };
    }
    issue.state = body.action === 'resolve' ? 'resolvido' : body.action === 'ignore' ? 'ignorado' : 'aberto';
    return { data };
  });
  res.json({ review: r.review, content: r.content, content_version: r.content_version });
}));

// ---------------- aprovação ----------------
reportsRouter.post('/:id/approve', ah(async (req, res) => {
  const body = parse(z.object({ acknowledge: z.boolean().default(false) }), req.body || {});
  const report = await getReport(req.user.id, req.params.id);
  if (report.status === 'aprovado') throw conflict('O relatório já está aprovado.');
  if (!report.content?.sections?.some((s) => s.content?.trim())) throw badRequest('Não há texto para aprovar. Gere ou escreva o relatório antes.');
  const open_ = (report.review?.issues || []).filter((i) => i.state === 'aberto');
  if (!report.review) {
    if (!body.acknowledge) throw new AppError(428, 'A revisão inteligente ainda não foi executada.', { needs: 'review' });
  } else if (open_.length && !body.acknowledge) {
    throw new AppError(428, `Há ${open_.length} alerta(s) de revisão em aberto.`, { needs: 'acknowledge', open: open_.length });
  }
  const r = await mutateReport(req.user.id, report.id, ({ data, content }) => ({
    data, content, snapshot: 'Versão aprovada',
    columns: { status: 'aprovado', approved_at: new Date(), approved_by: req.user.id },
  }));
  await audit(req, 'report.approve', 'report', r.id, { open_issues: open_.length });
  // Aprendizado: mede as edições feitas sobre o texto gerado e procura preferências (em segundo plano).
  onApproved(req.user.id, r.id).catch((e) => log('error', 'learning on approve failed', { error: e.message }));
  res.json(r);
}));

reportsRouter.post('/:id/reopen', ah(async (req, res) => {
  const report = await getReport(req.user.id, req.params.id);
  if (report.status !== 'aprovado') throw badRequest('O relatório não está aprovado.');
  const r = await mutateReport(req.user.id, report.id, ({ data }) => ({ data, columns: { status: 'rascunho', approved_at: null, approved_by: null } }));
  await audit(req, 'report.reopen', 'report', r.id);
  res.json(r);
}));

// ---------------- exportação e prévia ----------------
const cache = new Map(); // chave: id:content_version:status:settings → { docx, pdf, pages }
const cacheKey = async (userId, r) => {
  const s = await one('SELECT updated_at FROM settings WHERE user_id=$1', [userId]);
  const t = r.template_id ? await one('SELECT version FROM templates WHERE id=$1', [r.template_id]) : null;
  return `${r.id}:${r.content_version}:${r.status}:${s?.updated_at?.getTime?.() || 0}:${r.template_id || ''}:${t?.version || 0}`;
};
function remember(key, val) { cache.set(key, val); if (cache.size > 12) cache.delete(cache.keys().next().value); return val; }

async function renderDocx(req, report) {
  const key = await cacheKey(req.user.id, report);
  const hit = cache.get(key) || {};
  if (hit.docx) return { key, hit };
  const patient = await getPatient(req.user.id, report.patient_id);
  const template = report.template_id ? await getTemplate(req.user.id, report.template_id).catch(() => null) : null;
  const settings = await getSettings(req.user.id);
  hit.docx = await buildDocx({ userId: req.user.id, report, patient, template, settings });
  hit.name = `${fileSafe(kindLabel(report.kind))}_${fileSafe(patient.name || patient.identifier)}_${report.assessment_date || ''}${report.status !== 'aprovado' ? '_RASCUNHO' : ''}`;
  remember(key, hit);
  return { key, hit };
}

function requireContent(report) {
  if (!report.content?.sections?.length) throw badRequest('Gere ou escreva o relatório antes de exportar.');
}

reportsRouter.get('/:id/export/docx', ah(async (req, res) => {
  const report = await getReport(req.user.id, req.params.id);
  requireContent(report);
  const { hit } = await renderDocx(req, report);
  await audit(req, 'report.export', 'report', report.id, { format: 'docx', status: report.status });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${hit.name}.docx`)}`);
  res.send(hit.docx);
}));

reportsRouter.get('/:id/export/pdf', ah(async (req, res) => {
  const report = await getReport(req.user.id, req.params.id);
  requireContent(report);
  const { hit } = await renderDocx(req, report);
  if (!hit.pdf) await ensureUserFonts(req.user.id);
  hit.pdf ||= await docxToPdf(hit.docx);
  await audit(req, 'report.export', 'report', report.id, { format: 'pdf', status: report.status });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${hit.name}.pdf`)}`);
  res.send(hit.pdf);
}));

reportsRouter.get('/:id/preview', ah(async (req, res) => {
  const report = await getReport(req.user.id, req.params.id);
  requireContent(report);
  const { hit } = await renderDocx(req, report);
  if (!hit.pdf) await ensureUserFonts(req.user.id);
  hit.pdf ||= await docxToPdf(hit.docx);
  hit.pages ||= await pdfToPngs(hit.pdf, { dpi: 96 });
  res.json({ pages: hit.pages, content_version: report.content_version });
}));
