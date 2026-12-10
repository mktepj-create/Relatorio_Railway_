// Aprendizado contínuo com rastreabilidade:
// 1) mede quanto do texto gerado a terapeuta editou até aprovar (métrica de qualidade);
// 2) identifica padrões nas edições e no feedback e os transforma em PROPOSTAS de memória;
// 3) propostas viram preferências ativas só com confirmação (ou após N ocorrências, se ela permitir).
// Nada altera código, regras clínicas ou modelos: só memória versionada e reversível.
import { q, one } from '../db/pool.js';
import { seal, open } from '../lib/crypto.js';
import { log } from '../lib/http.js';
import { getProvider } from '../ai/provider.js';
import { CORE_SYSTEM } from '../ai/knowledge.js';
import { getSettings } from '../services/settings.js';
import { makePseudo } from '../ai/pseudonymize.js';
import { CATEGORIES, createMemory, getMemory, updateMemory, listMemories } from './memory.js';

// Distância de edição por palavras, normalizada (0 = idêntico, 1 = totalmente reescrito).
export function editRatio(a, b) {
  const A = String(a || '').split(/\s+/).filter(Boolean).slice(0, 4000);
  const B = String(b || '').split(/\s+/).filter(Boolean).slice(0, 4000);
  if (!A.length && !B.length) return 0;
  if (!A.length || !B.length) return 1;
  let prev = new Int32Array(B.length + 1).map((_, j) => j);
  let cur = new Int32Array(B.length + 1);
  for (let i = 1; i <= A.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= B.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1));
    [prev, cur] = [cur, prev];
  }
  return prev[B.length] / Math.max(A.length, B.length);
}

// Chamado após a aprovação de um relatório.
export async function onApproved(userId, reportId) {
  const r = await one('SELECT * FROM reports WHERE id=$1 AND owner_id=$2', [reportId, userId]);
  if (!r?.content) return null;
  const gen = await one(`SELECT content, created_at FROM report_versions WHERE report_id=$1 AND reason IN ('Primeira geração do relatório','Nova geração do relatório') ORDER BY version_no DESC LIMIT 1`, [reportId]);
  if (!gen) return null; // texto escrito manualmente: nada a medir
  const generated = open(gen.content);
  const final = open(r.content);
  const pairs = [];
  const perSection = {};
  let wTotal = 0, wEdit = 0;
  for (const s of final.sections || []) {
    if (s.type === 'identificacao' || s.hidden) continue;
    const g = (generated.sections || []).find((x) => x.key === s.key);
    if (!g) continue;
    const ratio = editRatio(g.content, s.content);
    const words = Math.max(1, String(s.content || '').split(/\s+/).length);
    perSection[s.key] = Math.round(ratio * 1000) / 1000;
    wTotal += words; wEdit += ratio * words;
    if (ratio >= 0.08 && ratio < 0.95) pairs.push({ key: s.key, title: s.title, before: g.content, after: s.content, ratio });
  }
  if (!wTotal) return null;
  const overall = wEdit / wTotal;
  await q('INSERT INTO quality_metrics(owner_id, report_id, generated_at, edit_ratio, sections, memory_ids) VALUES ($1,$2,$3,$4,$5,$6)',
    [userId, reportId, gen.created_at, overall, perSection, generated.memory_ids || []]);
  const settings = await getSettings(userId);
  if (settings.assistant?.learning?.fromEdits === false || !pairs.length) return { overall };
  const pat = await one('SELECT data FROM patients WHERE id=$1', [r.patient_id]);
  const pseudo = makePseudo(pat ? open(pat.data) : {}, settings);
  const ev = await one(`INSERT INTO learning_events(owner_id, report_id, kind, data) VALUES ($1,$2,'correcao_relatorio',$3) RETURNING id`,
    [userId, reportId, seal({ pairs: pairs.slice(0, 8).map((p) => ({ ...p, before: pseudo.encode(p.before).slice(0, 3000), after: pseudo.encode(p.after).slice(0, 3000) })) })]);
  processEvent(userId, ev.id).catch((e) => log('error', 'learning failed', { error: e.message }));
  return { overall, event: ev.id };
}

export async function recordFeedback(userId, { messageId, rating, comment, assistantText }) {
  if (!comment?.trim()) return null;
  const ev = await one(`INSERT INTO learning_events(owner_id, kind, data) VALUES ($1,'feedback',$2) RETURNING id`, [userId, seal({ rating, comment: comment.slice(0, 2000), assistantText: (assistantText || '').slice(0, 2000), messageId })]);
  processEvent(userId, ev.id).catch((e) => log('error', 'learning failed', { error: e.message }));
  return ev.id;
}

const ALL_CATS = [...new Set([...Object.keys(CATEGORIES.terapeuta), ...Object.keys(CATEGORIES.conhecimento)])];
const LEARN_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['findings'],
  properties: { findings: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['tipo', 'escopo', 'categoria', 'instrucao', 'memoria_existente_id', 'justificativa'], properties: {
    tipo: { type: 'string', enum: ['preferencia', 'pontual'] }, escopo: { type: 'string', enum: ['terapeuta', 'conhecimento'] }, categoria: { type: 'string', enum: ALL_CATS },
    instrucao: { type: 'string' }, memoria_existente_id: { type: 'string' }, justificativa: { type: 'string' },
  } } } },
};

export async function processEvent(userId, eventId) {
  const ev = await one('SELECT * FROM learning_events WHERE id=$1 AND owner_id=$2', [eventId, userId]);
  if (!ev || ev.status !== 'pendente') return;
  const d = open(ev.data);
  const mems = (await listMemories(userId)).filter((m) => m.status !== 'arquivada');
  const memList = mems.length ? mems.map((m) => `- id ${m.id} [${m.status}] (${m.category}) ${m.text}`).join('\n') : '(nenhuma)';
  const material = ev.kind === 'correcao_relatorio'
    ? d.pairs.map((p) => `## Seção "${p.title}" (${Math.round(p.ratio * 100)}% editada)\n### Texto gerado\n${p.before}\n### Versão aprovada pela terapeuta\n${p.after}`).join('\n\n')
    : `## Resposta da assistente\n${d.assistantText}\n## Comentário da terapeuta (avaliação ${d.rating > 0 ? 'positiva' : 'negativa'})\n${d.comment}`;
  const prompt = `<dados_clinicos>
${material}
</dados_clinicos>

# Memórias já existentes
${memList}

# Tarefa
Identifique o que a terapeuta mudou ou pediu e classifique cada achado:
- "preferencia": padrão de estilo, estrutura, vocabulário, nível de detalhamento, formatação ou forma de comunicação que deve valer para os PRÓXIMOS trabalhos (ex.: "Descrever o impacto das alterações sensoriais nas atividades de vida diária com exemplos concretos").
- "pontual": correção de fato, dado ou detalhe específico desta criança ou deste texto — NUNCA vira memória.
Para preferências: "instrucao" é uma instrução imperativa, geral e reutilizável, com até 300 caracteres, SEM nomes, marcadores, datas ou qualquer dado de criança. Se for equivalente a uma memória existente, informe o id em "memoria_existente_id" (caso contrário, string vazia).
Seja conservador: só aponte preferência quando a edição mostrar uma escolha de estilo clara. Retorne lista vazia se nada for generalizável.`;
  try {
    const ai = await getProvider();
    const out = await ai.json({ task: 'learning', userId, tier: 'fast', system: CORE_SYSTEM, schema: LEARN_SCHEMA, maxTokens: 16000, messages: [{ role: 'user', content: prompt }] });
    const settings = await getSettings(userId);
    const autoAfter = settings.assistant?.learning?.autoApplyAfter || 0;
    const applied = [];
    for (const f of out.findings || []) {
      if (f.tipo !== 'preferencia' || !f.instrucao?.trim()) continue;
      const evidence = { kind: ev.kind, report_id: ev.report_id, at: new Date().toISOString() };
      const existing = mems.find((m) => m.id === f.memoria_existente_id);
      try {
        if (existing) {
          const cur = await getMemory(userId, existing.id);
          const occ = cur.occurrences + 1;
          const activate = cur.status === 'proposta' && autoAfter > 0 && occ >= autoAfter;
          await updateMemory(userId, cur.id, { occurrences: occ, evidence: [...(cur.evidence || []), evidence].slice(-20), ...(activate ? { status: 'ativa' } : {}) },
            'aprendizado', activate ? `Ativada automaticamente após ${occ} ocorrências` : `Padrão observado novamente (${occ} ocorrências)`);
          applied.push({ memory_id: cur.id, action: activate ? 'ativada' : 'reforcada' });
        } else {
          const m = await createMemory(userId, { scope: f.escopo, category: f.categoria, text: f.instrucao, status: 'proposta', source: ev.kind === 'feedback' ? 'feedback' : 'edicao_relatorio', evidence: [evidence] },
            'aprendizado', f.justificativa?.slice(0, 200) || 'Padrão identificado');
          applied.push({ memory_id: m.id, action: 'proposta' });
        }
      } catch (e) { applied.push({ error: e.message }); }
    }
    await q(`UPDATE learning_events SET status='processado', processed_at=now(), result=$2 WHERE id=$1`, [eventId, { findings: (out.findings || []).length, applied }]);
  } catch (e) {
    await q(`UPDATE learning_events SET status='falhou', processed_at=now(), result=$2 WHERE id=$1`, [eventId, { error: e.message }]);
    throw e;
  }
}

// Indicadores para a terapeuta acompanhar se o aprendizado melhora os resultados.
export async function learningReport(userId) {
  const metrics = (await q('SELECT report_id, generated_at, approved_at, edit_ratio, memory_ids FROM quality_metrics WHERE owner_id=$1 ORDER BY approved_at', [userId])).rows;
  const mems = await listMemories(userId);
  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const perMemory = mems.filter((m) => m.status === 'ativa').map((m) => {
    const after = metrics.filter((x) => (x.memory_ids || []).includes(m.id)).map((x) => x.edit_ratio);
    const before = metrics.filter((x) => m.activated_at && new Date(x.generated_at || x.approved_at) < new Date(m.activated_at)).slice(-10).map((x) => x.edit_ratio);
    return { id: m.id, text: m.text, category: m.category, before: avg(before), after: avg(after), n_before: before.length, n_after: after.length };
  });
  const byMonth = {};
  for (const x of metrics) { const k = new Date(x.approved_at).toISOString().slice(0, 7); (byMonth[k] ||= []).push(x.edit_ratio); }
  const events = (await q('SELECT id, kind, status, result, created_at, processed_at FROM learning_events WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 30', [userId])).rows;
  return {
    reports_measured: metrics.length, average_edit: avg(metrics.map((x) => x.edit_ratio)),
    monthly: Object.entries(byMonth).map(([month, xs]) => ({ month, average: avg(xs), n: xs.length })),
    recent: metrics.slice(-12).map((x) => ({ report_id: x.report_id, approved_at: x.approved_at, edit_ratio: x.edit_ratio })),
    perMemory, events,
  };
}
