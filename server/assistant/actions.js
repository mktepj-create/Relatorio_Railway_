// Histórico de ações da assistente e ações pendentes de confirmação (nível 3).
import { q, one } from '../db/pool.js';
import { seal, open } from '../lib/crypto.js';
import { AppError, log } from '../lib/http.js';
import { TOOL_MAP, ToolError } from './tools.js';

const mapAction = (r) => ({ id: r.id, tool: r.tool, level: r.level, status: r.status, confirmed_via: r.confirmed_via, conversation_id: r.conversation_id, created_at: r.created_at, resolved_at: r.resolved_at, ...open(r.data) });

export async function logAction(ctx, { tool, level, status, params, summary, result, error }) {
  try {
    await q('INSERT INTO assistant_actions(owner_id, conversation_id, tool, level, status, data, resolved_at) VALUES ($1,$2,$3,$4,$5,$6, now())',
      [ctx.userId, ctx.conversationId || null, tool, level, status, seal({ params: ctx.reg.decodeDeep(params || {}), summary: summary || null, result: result || null, error: error || null })]);
  } catch (e) { log('error', 'action log failed', { error: e.message }); }
}

export async function createPending(ctx, tool, prep, params) {
  const { summary, fields = [], ...extra } = prep;
  const r = await one('INSERT INTO assistant_actions(owner_id, conversation_id, tool, level, status, data) VALUES ($1,$2,$3,3,\'pendente\',$4) RETURNING *',
    [ctx.userId, ctx.conversationId || null, tool.name, seal({ params: ctx.reg.decodeDeep(params || {}), summary, fields, extra })]);
  return mapAction(r);
}

export const publicCard = (a) => ({ id: a.id, tool: a.tool, label: TOOL_MAP[a.tool]?.label, summary: a.summary, fields: a.fields || [], status: a.status, created_at: a.created_at, conversation_id: a.conversation_id, result: a.result, error: a.error });

export async function listPending(userId, conversationId) {
  await q(`UPDATE assistant_actions SET status='expirada', resolved_at=now() WHERE owner_id=$1 AND status='pendente' AND created_at < now() - interval '24 hours'`, [userId]);
  const rows = (await q(`SELECT * FROM assistant_actions WHERE owner_id=$1 AND status='pendente' ${conversationId ? 'AND conversation_id=$2' : ''} ORDER BY created_at`, conversationId ? [userId, conversationId] : [userId])).rows;
  return rows.map(mapAction);
}

export async function listActions(userId, { limit = 200 } = {}) {
  const rows = (await q('SELECT * FROM assistant_actions WHERE owner_id=$1 ORDER BY created_at DESC LIMIT $2', [userId, limit])).rows;
  return rows.map(mapAction);
}

// Executa a ação confirmada pela terapeuta (clique ou fala). Em caso de erro, a ação continua pendente para correção.
export async function confirmAction(ctx, id, { via, values = {} }) {
  const r = await one('SELECT * FROM assistant_actions WHERE id=$1 AND owner_id=$2', [id, ctx.userId]);
  if (!r) throw new AppError(404, 'Ação não encontrada.');
  const a = mapAction(r);
  if (a.status !== 'pendente') throw new AppError(409, `Esta ação já está ${a.status}.`);
  if (Date.now() - new Date(a.created_at).getTime() > 24 * 3600000) {
    await q(`UPDATE assistant_actions SET status='expirada', resolved_at=now() WHERE id=$1`, [id]);
    throw new AppError(409, 'Esta ação expirou. Peça novamente à assistente.');
  }
  const tool = TOOL_MAP[a.tool];
  const merged = Object.fromEntries((a.fields || []).map((f) => [f.key, f.readonly ? f.value : (values[f.key] ?? f.value)]));
  ctx.conversationId = a.conversation_id;
  try {
    const result = await tool.execute(ctx, merged, a.extra || {});
    await q(`UPDATE assistant_actions SET status='confirmada', confirmed_via=$3, resolved_at=now(), data=$4 WHERE id=$1 AND owner_id=$2`,
      [id, ctx.userId, via, seal({ ...open(r.data), confirmed_values: merged, result: result.resultado })]);
    return { ok: true, resultado: result.resultado, action: { ...publicCard(a), status: 'confirmada', result: result.resultado } };
  } catch (e) {
    const msg = e instanceof ToolError || e instanceof AppError ? e.message : 'Falha interna ao executar a ação.';
    if (!(e instanceof ToolError || e instanceof AppError)) log('error', 'action execute failed', { tool: a.tool, error: e.message });
    await q('UPDATE assistant_actions SET data=$3 WHERE id=$1 AND owner_id=$2', [id, ctx.userId, seal({ ...open(r.data), error: msg })]);
    return { ok: false, erro: msg, action: { ...publicCard(a), error: msg } };
  }
}

export async function cancelAction(userId, id) {
  const r = await one(`UPDATE assistant_actions SET status='cancelada', resolved_at=now() WHERE id=$1 AND owner_id=$2 AND status='pendente' RETURNING *`, [id, userId]);
  if (!r) throw new AppError(409, 'Ação não está mais pendente.');
  return publicCard(mapAction(r));
}
