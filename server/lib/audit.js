import { q } from '../db/pool.js';
import { log } from './http.js';

// Ações executadas pela assistente chegam por chamada interna (loopback) com um cabeçalho próprio;
// o cabeçalho vindo de fora é ignorado.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const viaAssistant = (req) => !!req?.get?.('X-Assistant-Action') && LOOPBACK.has(req?.socket?.remoteAddress);

// Registro de auditoria. Nunca grave conteúdo clínico em "meta".
export async function audit(req, action, entity = null, entityId = null, meta = {}) {
  try {
    await q('INSERT INTO audit_log(user_id, action, entity, entity_id, ip, meta) VALUES ($1,$2,$3,$4,$5,$6)', [
      req?.user?.id || null, action, entity, entityId, req?.ip || null, viaAssistant(req) ? { ...meta, via: 'assistente' } : meta,
    ]);
  } catch (e) {
    log('error', 'audit write failed', { action, error: e.message });
  }
}
