// Área dos responsáveis (sem login): acesso só pelo link individual. O token nunca é guardado — só o hash.
import express from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { q, one } from '../db/pool.js';
import { seal, open, sha256 } from '../lib/crypto.js';
import { ah, parse, badRequest, conflict, AppError, ip } from '../lib/http.js';
import { loadVersion } from '../services/forms/library.js';
import { prefillFor, prefillAnswer, answerable, generateOutput, therapistProfile } from '../services/forms/output.js';
import { analyzeResponse } from '../services/forms/analysis.js';
import { log } from '../lib/http.js';

export const publicFormsRouter = express.Router();
publicFormsRouter.use(rateLimit({ windowMs: 60000, limit: 120, standardHeaders: true, legacyHeaders: false, message: { error: 'Muitas requisições. Aguarde alguns segundos.' } }));
publicFormsRouter.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Robots-Tag', 'noindex, nofollow'); next(); });

const PURPOSE = 'As respostas serão usadas exclusivamente pela terapeuta ocupacional responsável pelo atendimento da criança, para avaliação e acompanhamento terapêutico. As informações ficam armazenadas de forma criptografada, com acesso restrito à profissional, e não são compartilhadas com terceiros nem usadas para treinar sistemas externos com dados identificáveis. Você pode pedir à terapeuta a correção ou a exclusão dos dados a qualquer momento (Lei Geral de Proteção de Dados — Lei nº 13.709/2018).';

async function access(req, { touch = false } = {}) {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]{30,80}$/.test(token)) throw new AppError(404, 'Link inválido. Confira se copiou o endereço completo ou peça um novo link à terapeuta.');
  const row = await one('SELECT * FROM form_requests WHERE token_hash=$1', [sha256(Buffer.from(token))]);
  if (!row) throw new AppError(404, 'Este link não é válido ou foi substituído por um novo. Peça à terapeuta o link mais recente.');
  if (row.status === 'revogado') throw new AppError(410, 'Este link foi desativado pela terapeuta. Se precisar responder, peça um novo link.');
  if (new Date(row.expires_at) < new Date()) throw new AppError(410, 'Este link expirou. Peça à terapeuta um novo link — suas respostas já salvas não se perdem.');
  const data = open(row.data);
  if (touch) {
    data.accessLog = [...(data.accessLog || []), { at: new Date().toISOString(), ip: (ip(req) || '').replace(/\.\d+$/, '.x'), ua: String(req.get('user-agent') || '').slice(0, 120) }].slice(-100);
    await q(`UPDATE form_requests SET access_count=access_count+1, opened_at=COALESCE(opened_at, now()), last_activity_at=now(), data=$2 WHERE id=$1`, [row.id, seal(data)]);
  }
  return { ...row, ...data };
}

// Só o que os responsáveis podem ver: nada de campos técnicos nem itens exclusivos da terapeuta.
function publicBlock(b) {
  return { id: b.id, type: b.type === 'texto_terapeuta' ? null : b.type, text: b.text, number: b.number, answer_type: b.answer_type, options: (b.options || []).map((o) => ({ value: o.value, label: o.label })), required: !!b.required, identification: b.audience === 'identificacao' };
}

async function loadForms(r) {
  const rows = (await q('SELECT * FROM form_responses WHERE request_id=$1 ORDER BY created_at', [r.id])).rows;
  const out = [];
  for (const row of rows) {
    const v = await loadVersion(r.owner_id, row.version_id);
    out.push({ row, v, answers: row.answers ? open(row.answers) : {}, data: open(row.data) });
  }
  // Mantém a ordem em que a terapeuta selecionou.
  const order = r.versionIds || [];
  out.sort((a, b) => order.indexOf(a.v.id) - order.indexOf(b.v.id));
  return out;
}

publicFormsRouter.get('/:token', ah(async (req, res) => {
  const r = await access(req, { touch: true });
  const patient = await one('SELECT data FROM patients WHERE id=$1', [r.patient_id]);
  const p = open(patient.data);
  const therapist = await one('SELECT name FROM users WHERE id=$1', [r.owner_id]);
  const forms = await loadForms(r);
  const pre = prefillFor(p, r, await therapistProfile(r.owner_id));
  res.json({
    child: (p.name || '').split(/\s+/)[0] || 'a criança',
    therapist: therapist?.name || '',
    message: r.message || '',
    recipient: r.recipient || 'familia',
    respondent: r.respondent || null,
    purpose: PURPOSE,
    consent: r.consent || null,
    expires_at: r.expires_at,
    status: r.status,
    forms: forms.map(({ row, v, answers, data }) => {
      const blocks = (v.blocks || []).filter((b) => b.audience !== 'terapeuta' && b.type !== 'texto_terapeuta');
      const initial = {};
      for (const b of blocks) if (answerable(b) && b.prefill && answers[b.id] == null) { const v = prefillAnswer(b, pre[b.prefill]); if (v != null) initial[b.id] = v; }
      return {
        id: v.id, name: v.template?.name || 'Questionário', status: row.status, submitted_at: row.submitted_at, reopenMessage: row.status === 'reaberto' ? data.reopenMessage || '' : '',
        blocks: blocks.map(publicBlock), answers: { ...initial, ...answers },
        clarifications: (data.clarifications || []).map((c) => ({ id: c.id, block: c.block, question: c.question, answer: c.answer, answeredAt: c.answeredAt })),
      };
    }),
  });
}));

publicFormsRouter.post('/:token/consent', ah(async (req, res) => {
  const r = await access(req);
  const b = parse(z.object({ accepted: z.literal(true, { errorMap: () => ({ message: 'É preciso concordar para continuar.' }) }), name: z.string().trim().min(2, 'Informe seu nome').max(160), relation: z.string().trim().max(60).default('') }), req.body);
  const { id, owner_id, patient_id, token_hash, status, expires_at, opened_at, last_activity_at, completed_at, access_count, created_at, updated_at, ...data } = r;
  data.consent = { at: new Date().toISOString(), name: b.name, relation: b.relation, text: PURPOSE };
  data.respondent = { name: b.name, relation: b.relation };
  await q('UPDATE form_requests SET data=$2, last_activity_at=now() WHERE id=$1', [r.id, seal(data)]);
  res.json({ consent: data.consent });
}));

function sanitize(blocks, input) {
  const out = {};
  const byId = new Map(blocks.filter(answerable).map((b) => [b.id, b]));
  for (const [k, v] of Object.entries(input || {})) {
    const b = byId.get(k);
    if (!b) continue;
    if (v == null || v === '') { out[k] = null; continue; }
    if (b.answer_type === 'multipla_escolha') {
      if (!Array.isArray(v)) throw badRequest(`Resposta inválida no item ${b.number || ''}.`);
      out[k] = v.map(String).filter((x) => b.options.some((o) => o.value === x));
    } else if (b.options?.length && ['escolha_unica', 'escala', 'sim_nao'].includes(b.answer_type)) {
      if (!b.options.some((o) => o.value === String(v))) throw badRequest(`Alternativa inválida no item ${b.number || ''}.`);
      out[k] = String(v);
    } else if (typeof v === 'boolean') out[k] = v;
    else if (b.answer_type === 'data') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw badRequest('Data inválida.');
      out[k] = String(v);
    } else out[k] = String(v).slice(0, 10000);
  }
  return out;
}

async function mustForm(r, versionId) {
  const forms = await loadForms(r);
  const f = forms.find((x) => x.v.id === versionId);
  if (!f) throw new AppError(404, 'Questionário não encontrado neste link.');
  return f;
}

// Salvamento automático.
publicFormsRouter.patch('/:token/forms/:vid', ah(async (req, res) => {
  const r = await access(req);
  if (!r.consent) throw conflict('Confirme a ciência sobre o uso das informações antes de responder.');
  const f = await mustForm(r, req.params.vid);
  if (f.row.status === 'concluido') throw conflict('Este questionário já foi enviado. Se precisar alterar algo, fale com a terapeuta.');
  const clean = sanitize(f.v.blocks || [], parse(z.object({ answers: z.record(z.any()) }), req.body).answers);
  const answers = { ...f.answers, ...clean };
  for (const k of Object.keys(answers)) if (answers[k] === null) delete answers[k];
  const newStatus = f.row.status === 'nao_iniciado' ? 'em_andamento' : f.row.status;
  await q('UPDATE form_responses SET answers=$2, status=$3, updated_at=now() WHERE id=$1', [f.row.id, seal(answers), newStatus]);
  await q(`UPDATE form_requests SET status=CASE WHEN status='enviado' THEN 'em_andamento' ELSE status END, last_activity_at=now() WHERE id=$1`, [r.id]);
  res.json({ saved: true, at: new Date().toISOString(), status: newStatus });
}));

publicFormsRouter.post('/:token/forms/:vid/submit', ah(async (req, res) => {
  const r = await access(req);
  if (!r.consent) throw conflict('Confirme a ciência sobre o uso das informações antes de enviar.');
  const f = await mustForm(r, req.params.vid);
  if (f.row.status === 'concluido') return res.json({ ok: true, already: true });
  // Dados de identificação já conhecidos (mostrados preenchidos) passam a fazer parte das respostas no envio.
  const patient = open((await one('SELECT data FROM patients WHERE id=$1', [r.patient_id])).data);
  const pre = prefillFor(patient, r, await therapistProfile(r.owner_id));
  let changed = false;
  for (const b of f.v.blocks || []) if (answerable(b) && b.prefill && f.answers[b.id] == null) { const v = prefillAnswer(b, pre[b.prefill]); if (v != null) { f.answers[b.id] = v; changed = true; } }
  if (changed) await q('UPDATE form_responses SET answers=$2 WHERE id=$1', [f.row.id, seal(f.answers)]);
  const missing = (f.v.blocks || []).filter((b) => answerable(b) && b.required && (f.answers[b.id] == null || f.answers[b.id] === '' || (Array.isArray(f.answers[b.id]) && !f.answers[b.id].length)));
  if (missing.length) throw badRequest(`Faltam respostas obrigatórias: ${missing.map((b) => b.number || b.text.slice(0, 40)).join(', ')}.`);
  const data = f.data;
  data.history = [...(data.history || []), { at: new Date().toISOString(), by: 'responsavel', action: 'enviado' }];
  await q(`UPDATE form_responses SET status='concluido', submitted_at=now(), data=$2, updated_at=now() WHERE id=$1`, [f.row.id, seal(data)]);
  const left = await one(`SELECT count(*)::int n FROM form_responses WHERE request_id=$1 AND status<>'concluido'`, [r.id]);
  if (!left.n) await q(`UPDATE form_requests SET status='concluido', completed_at=now(), last_activity_at=now() WHERE id=$1`, [r.id]);
  processSubmitted(r.owner_id, f.row.id);
  res.json({ ok: true, allDone: !left.n });
}));

// Assim que a família envia: análise das respostas e preenchimento automático do documento original (com auditoria).
const pending = [];
let running = false;
export function processSubmitted(ownerId, responseId) {
  pending.push([ownerId, responseId]);
  if (running) return;
  running = true;
  (async () => {
    while (pending.length) {
      const [o, id] = pending.shift();
      try { await analyzeResponse(o, id); } catch (e) { log('error', 'form analysis', { error: e.message }); }
      try { await generateOutput(o, id, { byUser: null }); } catch (e) { log('error', 'form auto output', { error: e.message }); }
    }
  })().finally(() => { running = false; if (pending.length) processSubmitted(...pending.shift()); });
}

publicFormsRouter.post('/:token/forms/:vid/clarifications/:cid', ah(async (req, res) => {
  const r = await access(req);
  const f = await mustForm(r, req.params.vid);
  const { answer } = parse(z.object({ answer: z.string().trim().min(1, 'Escreva sua resposta').max(4000) }), req.body);
  const data = f.data;
  const c = (data.clarifications || []).find((x) => x.id === req.params.cid);
  if (!c) throw new AppError(404, 'Pergunta não encontrada.');
  c.answer = answer;
  c.answeredAt = new Date().toISOString();
  data.history = [...(data.history || []), { at: c.answeredAt, by: 'responsavel', action: 'esclarecimento_respondido', block: c.block, after: answer }];
  await q('UPDATE form_responses SET data=$2, updated_at=now() WHERE id=$1', [f.row.id, seal(data)]);
  res.json({ ok: true });
}));
