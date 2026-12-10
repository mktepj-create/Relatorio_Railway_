// Agente da assistente: entende o pedido, usa ferramentas reais, respeita permissões e responde em streaming.
import { q, one } from '../db/pool.js';
import { seal, open } from '../lib/crypto.js';
import { AppError, log } from '../lib/http.js';
import { getProvider } from '../ai/provider.js';
import { CORE_SYSTEM } from '../ai/knowledge.js';
import { getSettings } from '../services/settings.js';
import { kindLabel, STATUS_LABELS } from '../../shared/schema.js';
import { loadRegistry, streamDecoder, norm } from './registry.js';
import { personaPrompt, contextBlock } from './persona.js';
import { memoryBlock } from './memory.js';
import { TOOL_MAP, toolDefs, internalApi, ToolError } from './tools.js';
import { logAction, createPending, listPending, confirmAction, cancelAction, publicCard } from './actions.js';

const MAX_STEPS = 8;
const HISTORY = 16;

// Confirmação e recusa reconhecidas de forma determinística — nunca pelo modelo.
// Aceita só frases curtas compostas por palavras de concordância ("sim, pode registrar", "ok, confirma").
const STRONG = new Set(['sim', 'pode', 'confirmo', 'confirma', 'confirmado', 'confirmada', 'ok', 'okay', 'claro', 'isso', 'manda', 'certo', 'correto', 'perfeito', 'fechado', 'afirmativo', 'beleza']);
const FILLER = new Set(['mesmo', 'por', 'favor', 'pode', 'sim', 'e', 'la', 'ai', 'entao', 'registrar', 'registra', 'salvar', 'salva', 'aprovar', 'aprova', 'cadastrar', 'cadastra', 'fazer', 'faz', 'confirmar', 'seguir', 'segue', 'mandar', 'atualizar', 'atualiza', 'adicionar', 'adiciona', 'criar', 'cria', 'esta', 'tudo', 'certo', 'bem', 'obrigada', 'obrigado']);
const DENY = /^(nao|cancela|cancelar|cancele|negativo|esquece|deixa|melhor nao|agora nao|para|pare)\b/;

export function classifyReply(text, assistantName) {
  let t = norm(text).replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();
  const n = norm(assistantName || '');
  if (n && (t === n || t.startsWith(`${n} `))) t = t.slice(n.length).trim();
  if (!t) return null;
  if (DENY.test(t)) return 'nao';
  const words = t.split(' ');
  if (words.length <= 6 && STRONG.has(words[0]) && words.every((w) => STRONG.has(w) || FILLER.has(w))) return 'sim';
  return null;
}

export async function ensureConversation(userId, id, firstText) {
  if (id) {
    const c = await one('SELECT * FROM assistant_conversations WHERE id=$1 AND owner_id=$2', [id, userId]);
    if (c) return c;
  }
  return one('INSERT INTO assistant_conversations(owner_id, data) VALUES ($1,$2) RETURNING *', [userId, seal({ title: (firstText || 'Conversa').slice(0, 70) })]);
}

async function saveMessage(convId, role, data) {
  const r = await one('INSERT INTO assistant_messages(conversation_id, role, data) VALUES ($1,$2,$3) RETURNING id, created_at', [convId, role, seal(data)]);
  await q('UPDATE assistant_conversations SET updated_at=now() WHERE id=$1', [convId]);
  return r;
}

async function loadHistory(convId) {
  const rows = (await q('SELECT role, data FROM assistant_messages WHERE conversation_id=$1 AND role IN (\'user\',\'assistant\') ORDER BY created_at DESC LIMIT $2', [convId, HISTORY])).rows.reverse();
  const msgs = [];
  for (const r of rows) {
    const d = open(r.data);
    const content = d.ctx || d.text || '';
    if (!content) continue;
    if (msgs.length && msgs[msgs.length - 1].role === r.role) msgs[msgs.length - 1].content += `\n${content}`;
    else msgs.push({ role: r.role, content });
  }
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  return msgs;
}

async function screenContext(ctx, context) {
  const out = { route: context?.path || '' };
  if (context?.patient_id && ctx.reg.byId.has(context.patient_id)) {
    out.patient_id = context.patient_id;
    out.patientLabel = ctx.reg.label(ctx.reg.byId.get(context.patient_id));
  }
  if (context?.report_id) {
    const r = await one('SELECT id, patient_id, kind, status, assessment_date FROM reports WHERE id=$1 AND owner_id=$2', [context.report_id, ctx.userId]).catch(() => null);
    if (r) {
      out.report_id = r.id;
      out.patient_id = out.patient_id || r.patient_id;
      out.patientLabel = out.patientLabel || ctx.reg.label(ctx.reg.byId.get(r.patient_id));
      out.report = { id: r.id, kindLabel: kindLabel(r.kind), date: r.assessment_date, status: STATUS_LABELS[r.status], patientLabel: ctx.reg.label(ctx.reg.byId.get(r.patient_id)) };
    }
  }
  return out;
}

export async function buildCtx(req, conversationId) {
  const userId = req.user.id;
  const settings = await getSettings(userId);
  const reg = await loadRegistry(userId, settings);
  return { userId, req, api: internalApi(req), reg, settings, client: [], conversationId };
}

export async function runAgent({ req, text, conversationId, mode = 'texto', context, emit, signal }) {
  const ctx = await buildCtx(req, null);
  const { reg, settings } = ctx;
  if (!settings.ai.enabled) throw new AppError(403, 'O uso da IA está desativado nas configurações de privacidade.');
  const clean = String(text || '').trim();
  const conv = await ensureConversation(ctx.userId, conversationId, clean);
  ctx.conversationId = conv.id;
  emit('meta', { conversation_id: conv.id });
  const screen = await screenContext(ctx, context);
  ctx.context = screen;
  const pending = await listPending(ctx.userId, conv.id);

  const userMsg = await saveMessage(conv.id, 'user', { text: clean, ctx: reg.encode(clean), mode });
  emit('user', { id: userMsg.id });

  // 1) Resposta direta a uma ação pendente: "sim" confirma, "não" cancela — sem passar pela IA.
  const reply = pending.length === 1 ? classifyReply(clean, settings.assistant?.name) : null;
  if (reply) {
    const a = pending[0];
    let textOut;
    let card;
    if (reply === 'sim') {
      const r = await confirmAction(ctx, a.id, { via: mode === 'voz' ? 'voz' : 'texto' });
      card = r.action;
      textOut = r.ok ? `Feito. ${r.resultado}` : `Não consegui concluir: ${r.erro} O cartão continua aberto para você ajustar.`;
    } else {
      card = await cancelAction(ctx.userId, a.id);
      textOut = `Certo, não vou fazer isso: ${a.summary.charAt(0).toLowerCase()}${a.summary.slice(1)}.`;
    }
    for (const c of ctx.client) emit('action', c);
    emit('delta', { text: textOut });
    const m = await saveMessage(conv.id, 'assistant', { text: textOut, ctx: reg.encode(textOut), mode, actions: [{ tool: a.tool, status: card.status, summary: a.summary }], client: ctx.client });
    emit('card', card);
    emit('done', { id: m.id, text: textOut, conversation_id: conv.id, client: ctx.client });
    return;
  }

  // 2) Fluxo com a IA e ferramentas.
  const history = await loadHistory(conv.id);
  history.pop(); // a mensagem atual será adicionada abaixo
  const recent = (await q(`SELECT data FROM assistant_messages WHERE conversation_id=$1 AND role='assistant' ORDER BY created_at DESC LIMIT 4`, [conv.id])).rows
    .map((r) => (open(r.data).text || '').split(/\s+/).slice(0, 5).join(' ')).filter(Boolean);
  const mem = await memoryBlock(ctx.userId);
  const system = [
    CORE_SYSTEM,
    personaPrompt(settings, { recentOpenings: recent, mode }),
    contextBlock({
      now: new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full', timeStyle: 'short' }),
      route: screen.route, patientLabel: screen.patientLabel, report: screen.report,
      pending: pending.map((p) => ({ id: p.id, summary: reg.encode(p.summary) })), memories: mem.text,
    }),
  ];
  const messages = [...history];
  const encodedUser = reg.encode(clean);
  if (messages.length && messages[messages.length - 1].role === 'user') messages[messages.length - 1].content += `\n${encodedUser}`;
  else messages.push({ role: 'user', content: encodedUser });

  const ai = await getProvider();
  const tools = toolDefs();
  let finalText = '';
  const actions = [];
  const cards = [];
  for (let step = 0; step < MAX_STEPS; step++) {
    const dec = streamDecoder(reg.decode);
    let turnText = '';
    const turn = await ai.agentTurn({
      task: 'assistant', userId: ctx.userId, system, messages, tools, signal, maxTokens: mode === 'voz' ? 8000 : 16000,
      onText: (d) => { turnText += d; const out = dec.push(d); if (out) emit('delta', { text: out }); },
    });
    const tail = dec.flush();
    if (tail) emit('delta', { text: tail });
    if (turnText.trim()) finalText += (finalText ? ' ' : '') + turnText.trim();
    messages.push({ role: 'assistant', content: turn.content });
    const uses = (turn.content || []).filter((b) => b.type === 'tool_use');
    if (!uses.length || turn.stop_reason !== 'tool_use') break;
    if (step === MAX_STEPS - 1) { finalText += ' (Parei aqui para não me estender demais; me diga como seguir.)'; break; }
    const results = [];
    for (const u of uses) {
      const tool = TOOL_MAP[u.name];
      let result;
      if (!tool) result = { ok: false, erro: 'Ferramenta inexistente.' };
      else {
        emit('status', { label: tool.label });
        try {
          if (tool.level === 3) {
            const prep = await tool.prepare(ctx, u.input || {});
            const act = await createPending(ctx, tool, prep, u.input);
            const card = publicCard(act);
            cards.push(card);
            emit('card', card);
            actions.push({ tool: tool.name, status: 'pendente', summary: prep.summary });
            result = { ok: true, status: 'pendente', resumo: reg.encode(prep.summary), observacao: 'Preparado e aguardando confirmação da terapeuta (na tela ou dizendo "sim"). NÃO foi executado ainda.' };
          } else {
            const before = ctx.client.length;
            result = await tool.run(ctx, u.input || {});
            for (const c of ctx.client.slice(before)) emit('action', c);
            await logAction(ctx, { tool: tool.name, level: tool.level, status: 'executada', params: u.input, summary: tool.label, result: reg.decode(JSON.stringify(result).slice(0, 400)) });
            actions.push({ tool: tool.name, status: 'executada', summary: tool.label });
          }
        } catch (e) {
          const msg = e instanceof ToolError || e instanceof AppError ? e.message : 'Falha interna ao executar a ferramenta.';
          if (!(e instanceof ToolError || e instanceof AppError)) log('error', 'tool failed', { tool: u.name, error: e.message, stack: e.stack?.split('\n').slice(0, 3).join(' | ') });
          await logAction(ctx, { tool: u.name, level: tool.level, status: 'falhou', params: u.input, error: msg });
          actions.push({ tool: u.name, status: 'falhou', summary: msg });
          result = { ok: false, erro: reg.encode(msg) };
        }
      }
      results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(result).slice(0, 24000), ...(result.ok === false ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
  }

  const shown = reg.decode(finalText) || 'Pronto.';
  const note = actions.length ? `\n[ações nesta resposta: ${actions.map((a) => `${a.tool} ${a.status}`).join('; ')}]` : '';
  const m = await saveMessage(conv.id, 'assistant', { text: shown, ctx: `${finalText}${note}`, mode, actions, cards: cards.map((c) => c.id), client: ctx.client });
  emit('done', { id: m.id, text: shown, conversation_id: conv.id, client: ctx.client, actions });
}
