import express from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { q, one } from '../db/pool.js';
import { seal, open } from '../lib/crypto.js';
import { ah, parse, AppError, badRequest, log } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { isUuid } from '../services/repo.js';
import { getSettings } from '../services/settings.js';
import { runAgent, buildCtx } from '../assistant/agent.js';
import { listPending, listActions, confirmAction, cancelAction, publicCard } from '../assistant/actions.js';
import * as mem from '../assistant/memory.js';
import * as planner from '../assistant/planner.js';
import { notifications, dismiss, computeItems, briefingSentence } from '../assistant/proactive.js';
import { learningReport, recordFeedback } from '../assistant/learning.js';
import { transcribe, speak, voiceInfo } from '../assistant/voice.js';

export const assistantRouter = express.Router();
const audioUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const chatLimiter = rateLimit({ windowMs: 60000, limit: 40, message: { error: 'Muitas mensagens em pouco tempo. Aguarde alguns segundos.' } });
const voiceLimiter = rateLimit({ windowMs: 60000, limit: 90, message: { error: 'Muitas requisições de voz em pouco tempo.' } });
const uuidOr404 = (id, what) => { if (!isUuid(id)) throw new AppError(404, `${what} não encontrado.`); return id; };

// ---------------- conversa (SSE) ----------------
assistantRouter.post('/chat', chatLimiter, ah(async (req, res) => {
  const body = parse(z.object({
    text: z.string().trim().min(1).max(6000), conversation_id: z.string().nullable().optional(), mode: z.enum(['voz', 'texto']).default('texto'),
    context: z.object({ path: z.string().max(300).optional(), patient_id: z.string().max(60).nullable().optional(), report_id: z.string().max(60).nullable().optional() }).partial().optional(),
  }), req.body);
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const emit = (event, data) => { if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const ctrl = new AbortController();
  let finished = false;
  res.on('close', () => { if (!finished) ctrl.abort(); });
  const beat = setInterval(() => !res.writableEnded && res.write(': ping\n\n'), 15000);
  try {
    await runAgent({ req, text: body.text, conversationId: isUuid(body.conversation_id) ? body.conversation_id : null, mode: body.mode, context: body.context, emit, signal: ctrl.signal });
  } catch (e) {
    if (!(e instanceof AppError)) log('error', 'assistant failed', { error: e.message, stack: e.stack?.split('\n').slice(0, 4).join(' | ') });
    emit('error', { error: e instanceof AppError ? e.message : 'A assistente encontrou um erro. Nada foi alterado sem confirmação; tente novamente.' });
  } finally {
    finished = true;
    clearInterval(beat);
    res.end();
  }
}));

assistantRouter.get('/conversations', ah(async (req, res) => {
  const rows = (await q(`SELECT c.id, c.data, c.created_at, c.updated_at, (SELECT count(*)::int FROM assistant_messages m WHERE m.conversation_id=c.id) n
    FROM assistant_conversations c WHERE c.owner_id=$1 ORDER BY c.updated_at DESC LIMIT 100`, [req.user.id])).rows;
  res.json(rows.map((r) => ({ id: r.id, created_at: r.created_at, updated_at: r.updated_at, messages: r.n, ...open(r.data) })));
}));

assistantRouter.get('/conversations/:id', ah(async (req, res) => {
  const c = await one('SELECT * FROM assistant_conversations WHERE id=$1 AND owner_id=$2', [uuidOr404(req.params.id, 'Conversa'), req.user.id]);
  if (!c) throw new AppError(404, 'Conversa não encontrada.');
  const msgs = (await q('SELECT id, role, data, created_at FROM assistant_messages WHERE conversation_id=$1 ORDER BY created_at', [c.id])).rows;
  const pending = await listPending(req.user.id, c.id);
  res.json({ id: c.id, ...open(c.data), messages: msgs.map((m) => { const { ctx, ...d } = open(m.data); return { id: m.id, role: m.role, created_at: m.created_at, ...d }; }), pending: pending.map(publicCard) });
}));

assistantRouter.delete('/conversations/:id', ah(async (req, res) => {
  await q('DELETE FROM assistant_conversations WHERE id=$1 AND owner_id=$2', [uuidOr404(req.params.id, 'Conversa'), req.user.id]);
  await audit(req, 'assistant.conversation_delete');
  res.json({ ok: true });
}));

assistantRouter.post('/messages/:id/feedback', ah(async (req, res) => {
  const body = parse(z.object({ rating: z.union([z.literal(1), z.literal(-1)]), comment: z.string().max(2000).optional() }), req.body);
  const m = await one(`SELECT m.id, m.data FROM assistant_messages m JOIN assistant_conversations c ON c.id=m.conversation_id WHERE m.id=$1 AND c.owner_id=$2 AND m.role='assistant'`, [uuidOr404(req.params.id, 'Mensagem'), req.user.id]);
  if (!m) throw new AppError(404, 'Mensagem não encontrada.');
  const d = open(m.data);
  await q('UPDATE assistant_messages SET data=$2 WHERE id=$1', [m.id, seal({ ...d, feedback: { rating: body.rating, comment: body.comment || '', at: new Date().toISOString() } })]);
  const ev = await recordFeedback(req.user.id, { messageId: m.id, rating: body.rating, comment: body.comment, assistantText: d.ctx || d.text });
  res.json({ ok: true, learning_event: ev });
}));

// ---------------- ações ----------------
assistantRouter.get('/actions', ah(async (req, res) => {
  const list = req.query.status === 'pendente' ? await listPending(req.user.id) : await listActions(req.user.id);
  res.json(list.map((a) => ({ ...publicCard(a), level: a.level, confirmed_via: a.confirmed_via, resolved_at: a.resolved_at, params: a.status === 'pendente' ? undefined : a.params })));
}));

assistantRouter.post('/actions/:id/confirm', ah(async (req, res) => {
  const body = parse(z.object({ values: z.record(z.string(), z.string().max(20000)).optional(), via: z.enum(['clique', 'voz', 'texto']).default('clique') }), req.body || {});
  const ctx = await buildCtx(req, null);
  const r = await confirmAction(ctx, uuidOr404(req.params.id, 'Ação'), { via: body.via, values: body.values || {} });
  await audit(req, r.ok ? 'assistant.action_confirmed' : 'assistant.action_failed', null, null, { tool: r.action.tool });
  if (r.ok && r.action.conversation_id) {
    await q('INSERT INTO assistant_messages(conversation_id, role, data) VALUES ($1,\'system\',$2)', [r.action.conversation_id, seal({ text: `Confirmado pela terapeuta: ${r.action.summary}. ${r.resultado}` })]);
  }
  res.status(r.ok ? 200 : 422).json({ ...r, client: ctx.client, ...(r.ok ? {} : { error: r.erro }) });
}));

assistantRouter.post('/actions/:id/cancel', ah(async (req, res) => {
  const card = await cancelAction(req.user.id, uuidOr404(req.params.id, 'Ação'));
  res.json(card);
}));

// ---------------- memória ----------------
assistantRouter.get('/memories', ah(async (req, res) => res.json({ categories: mem.CATEGORIES, items: await mem.listMemories(req.user.id) })));

const memSchema = z.object({ scope: z.enum(['terapeuta', 'conhecimento']), category: z.string().max(40), text: z.string().trim().min(5).max(600) });
assistantRouter.post('/memories', ah(async (req, res) => {
  const b = parse(memSchema, req.body);
  const m = await mem.createMemory(req.user.id, { ...b, status: 'ativa', source: 'manual' }, 'terapeuta', 'Criada manualmente');
  await audit(req, 'assistant.memory_create');
  res.status(201).json(m);
}));
assistantRouter.put('/memories/:id', ah(async (req, res) => {
  const b = parse(memSchema.partial().extend({ status: z.enum(['ativa', 'proposta', 'arquivada']).optional() }), req.body);
  const reason = b.status === 'ativa' ? 'Confirmada pela terapeuta' : b.status === 'arquivada' ? 'Desativada pela terapeuta' : 'Editada pela terapeuta';
  const m = await mem.updateMemory(req.user.id, uuidOr404(req.params.id, 'Memória'), b, 'terapeuta', reason);
  await audit(req, 'assistant.memory_update', null, null, { status: m.status });
  res.json(m);
}));
assistantRouter.delete('/memories/:id', ah(async (req, res) => {
  await mem.deleteMemory(req.user.id, uuidOr404(req.params.id, 'Memória'));
  await audit(req, 'assistant.memory_delete');
  res.json({ ok: true });
}));
assistantRouter.get('/memories/:id/versions', ah(async (req, res) => res.json(await mem.memoryVersions(req.user.id, uuidOr404(req.params.id, 'Memória')))));
assistantRouter.post('/memories/:id/versions/:n/restore', ah(async (req, res) => res.json(await mem.restoreMemoryVersion(req.user.id, uuidOr404(req.params.id, 'Memória'), Number(req.params.n)))));
assistantRouter.get('/learning', ah(async (req, res) => res.json(await learningReport(req.user.id))));

// ---------------- tarefas e lembretes ----------------
assistantRouter.get('/tasks', ah(async (req, res) => res.json({ tasks: await planner.listTasks(req.user.id, { includeDone: req.query.all === '1' }), reminders: await planner.listReminders(req.user.id) })));
assistantRouter.post('/tasks', ah(async (req, res) => {
  const b = parse(z.object({ title: z.string().max(300), notes: z.string().max(2000).optional(), due: z.string().max(30).nullable().optional(), patient_id: z.string().nullable().optional() }), req.body);
  res.status(201).json(await planner.createTask(req.user.id, { title: b.title, notes: b.notes, due: b.due, patientId: b.patient_id }));
}));
assistantRouter.put('/tasks/:id', ah(async (req, res) => {
  const b = parse(z.object({ title: z.string().max(300).optional(), notes: z.string().max(2000).optional(), due: z.string().max(30).nullable().optional(), status: z.enum(['aberta', 'concluida']).optional() }), req.body);
  res.json(await planner.updateTask(req.user.id, uuidOr404(req.params.id, 'Tarefa'), b));
}));
assistantRouter.delete('/tasks/:id', ah(async (req, res) => { await planner.deleteTask(req.user.id, uuidOr404(req.params.id, 'Tarefa')); res.json({ ok: true }); }));
assistantRouter.post('/reminders', ah(async (req, res) => {
  const b = parse(z.object({ text: z.string().max(500), when: z.string().max(30), recurrence: z.enum(['nenhuma', 'diaria', 'semanal', 'mensal']).default('nenhuma'), patient_id: z.string().nullable().optional() }), req.body);
  res.status(201).json(await planner.createReminder(req.user.id, { text: b.text, when: b.when, recurrence: b.recurrence, patientId: b.patient_id }));
}));
assistantRouter.post('/reminders/:id/done', ah(async (req, res) => res.json(await planner.completeReminder(req.user.id, uuidOr404(req.params.id, 'Lembrete')))));
assistantRouter.delete('/reminders/:id', ah(async (req, res) => { await planner.deleteReminder(req.user.id, uuidOr404(req.params.id, 'Lembrete')); res.json({ ok: true }); }));

// ---------------- proatividade ----------------
assistantRouter.get('/notifications', ah(async (req, res) => {
  const settings = await getSettings(req.user.id);
  res.json({ items: await notifications(req.user.id, settings) });
}));
assistantRouter.post('/notifications/dismiss', ah(async (req, res) => {
  const b = parse(z.object({ key: z.string().max(200), hours: z.number().min(1).max(24 * 60).optional() }), req.body);
  await dismiss(req.user.id, b.key, b.hours);
  res.json({ ok: true });
}));
assistantRouter.get('/briefing', ah(async (req, res) => {
  const settings = await getSettings(req.user.id);
  const items = await notifications(req.user.id, settings);
  const parts = briefingSentence(items);
  const h = Number(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo', hour: 'numeric', hour12: false }));
  const hello = h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
  const who = settings.assistant?.addressAs ? `, ${settings.assistant.addressAs}` : '';
  const text = parts.length ? `${hello}${who}. Temos ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} e ${parts[parts.length - 1]}` : parts[0]}.` : `${hello}${who}. Nada pendente por aqui no momento.`;
  res.json({ text, items: items.slice(0, 8) });
}));

// ---------------- voz ----------------
assistantRouter.get('/voice/info', ah(async (_req, res) => res.json(voiceInfo())));
assistantRouter.post('/voice/transcribe', voiceLimiter, audioUpload.single('audio'), ah(async (req, res) => {
  if (!req.file) throw badRequest('Áudio não recebido.');
  const text = await transcribe(req.file.buffer, req.file.mimetype || 'audio/webm');
  res.json({ text });
}));
assistantRouter.post('/voice/speak', voiceLimiter, ah(async (req, res) => {
  const b = parse(z.object({ text: z.string().min(1).max(1500), voice: z.string().max(40).optional() }), req.body);
  const settings = await getSettings(req.user.id);
  const audio = await speak(b.text, { voice: b.voice || settings.assistant?.voice?.serverVoice });
  res.setHeader('Content-Type', 'audio/mpeg');
  res.setHeader('Cache-Control', 'no-store');
  res.send(audio);
}));
