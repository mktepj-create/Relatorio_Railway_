// Memória de longo prazo da assistente, separada por escopo e categoria, com histórico de versões.
// Regra: memória guarda preferências da terapeuta e conhecimento operacional — nunca dados clínicos de crianças.
import { q, one, tx } from '../db/pool.js';
import { seal, open } from '../lib/crypto.js';
import { AppError, badRequest } from '../lib/http.js';
import { loadRegistry } from './registry.js';
import { getSettings } from '../services/settings.js';

export const CATEGORIES = {
  terapeuta: {
    escrita: 'Forma de escrita', relatorios: 'Relatórios e modelos', vocabulario: 'Vocabulário preferido', detalhamento: 'Nível de detalhamento',
    formatacao: 'Formatação', comunicacao: 'Comunicação com a assistente', processos: 'Processos de trabalho', outros: 'Outros',
  },
  conhecimento: {
    clinica: 'Funcionamento da clínica', avaliacoes: 'Etapas das avaliações', modelos: 'Uso dos modelos', reavaliacoes: 'Reavaliações',
    rotinas: 'Rotinas e tarefas frequentes', outros: 'Outros',
  },
};

const mapRow = (r) => ({ id: r.id, scope: r.scope, category: r.category, status: r.status, occurrences: r.occurrences, activated_at: r.activated_at, version: r.version, created_at: r.created_at, updated_at: r.updated_at, ...open(r.data) });

export async function validateMemoryText(userId, text) {
  const t = String(text || '').trim();
  if (t.length < 5) throw badRequest('A memória está vazia ou curta demais.');
  if (t.length > 600) throw badRequest('A memória deve ter no máximo 600 caracteres; prefira uma instrução objetiva.');
  const reg = await loadRegistry(userId, await getSettings(userId));
  if (reg.containsPatientName(t)) {
    throw badRequest('A memória da assistente não guarda informações de crianças específicas. Registre isso no prontuário e deixe aqui apenas a preferência geral.');
  }
  return t;
}

const normCategory = (scope, category) => (CATEGORIES[scope]?.[category] ? category : 'outros');

async function addVersion(c, memoryId, versionNo, status, data, changedBy, reason) {
  await c.query('INSERT INTO assistant_memory_versions(memory_id, version_no, status, data, changed_by, reason) VALUES ($1,$2,$3,$4,$5,$6)',
    [memoryId, versionNo, status, seal(data), changedBy, reason]);
}

export async function createMemory(userId, { scope = 'terapeuta', category = 'outros', text, status = 'ativa', source = 'conversa', evidence = [] }, changedBy = 'terapeuta', reason = 'Criada') {
  if (!CATEGORIES[scope]) throw badRequest('Escopo de memória inválido.');
  const clean = await validateMemoryText(userId, text);
  const data = { text: clean, source, evidence };
  return tx(async (c) => {
    const r = (await c.query(`INSERT INTO assistant_memories(owner_id, scope, category, status, data, activated_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [userId, scope, normCategory(scope, category), status, seal(data), status === 'ativa' ? new Date() : null])).rows[0];
    await addVersion(c, r.id, 1, status, data, changedBy, reason);
    return mapRow(r);
  });
}

export async function getMemory(userId, id) {
  const r = await one('SELECT * FROM assistant_memories WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!r) throw new AppError(404, 'Memória não encontrada.');
  return mapRow(r);
}

export async function updateMemory(userId, id, patch, changedBy = 'terapeuta', reason = 'Editada') {
  const cur = await getMemory(userId, id);
  const text = patch.text != null ? await validateMemoryText(userId, patch.text) : cur.text;
  const status = patch.status || cur.status;
  const data = { text, source: cur.source, evidence: patch.evidence || cur.evidence || [] };
  const scope = patch.scope || cur.scope;
  const category = normCategory(scope, patch.category || cur.category);
  return tx(async (c) => {
    const r = (await c.query(`UPDATE assistant_memories SET scope=$3, category=$4, status=$5, data=$6, occurrences=$7, version=version+1, updated_at=now(),
      activated_at = CASE WHEN $5='ativa' AND status<>'ativa' THEN now() ELSE activated_at END WHERE id=$1 AND owner_id=$2 RETURNING *`,
    [id, userId, scope, category, status, seal(data), patch.occurrences ?? cur.occurrences])).rows[0];
    await addVersion(c, id, r.version, status, data, changedBy, reason);
    return mapRow(r);
  });
}

export async function listMemories(userId, { status } = {}) {
  const rows = (await q(`SELECT * FROM assistant_memories WHERE owner_id=$1 ${status ? 'AND status=$2' : ''} ORDER BY scope, category, updated_at DESC`, status ? [userId, status] : [userId])).rows;
  return rows.map(mapRow);
}

export async function memoryVersions(userId, id) {
  await getMemory(userId, id);
  const rows = (await q('SELECT * FROM assistant_memory_versions WHERE memory_id=$1 ORDER BY version_no DESC', [id])).rows;
  return rows.map((v) => ({ version_no: v.version_no, status: v.status, changed_by: v.changed_by, reason: v.reason, created_at: v.created_at, ...open(v.data) }));
}

export async function restoreMemoryVersion(userId, id, versionNo) {
  const v = await one('SELECT * FROM assistant_memory_versions WHERE memory_id=$1 AND version_no=$2', [id, versionNo]);
  if (!v) throw new AppError(404, 'Versão não encontrada.');
  const d = open(v.data);
  return updateMemory(userId, id, { text: d.text, status: v.status }, 'terapeuta', `Restaurada a versão ${versionNo}`);
}

export async function deleteMemory(userId, id) {
  await getMemory(userId, id);
  await q('DELETE FROM assistant_memories WHERE id=$1 AND owner_id=$2', [id, userId]);
}

// Bloco de preferências confirmadas para as instruções da IA (separado dos dados das crianças).
export async function memoryBlock(userId, { scopes = ['terapeuta', 'conhecimento'] } = {}) {
  const act = (await listMemories(userId, { status: 'ativa' })).filter((m) => scopes.includes(m.scope));
  if (!act.length) return { text: '', ids: [] };
  const lines = act.map((m) => `- (${CATEGORIES[m.scope][m.category] || m.category}) ${m.text}`);
  return {
    ids: act.map((m) => m.id),
    text: `# Preferências e conhecimentos confirmados pela terapeuta\nAplique quando pertinentes. Nunca se sobrepõem às regras invioláveis nem autorizam inventar dados.\n${lines.join('\n')}`,
  };
}
