// Provedor de IA desacoplado do restante do sistema.
// Para trocar de modelo: variáveis AI_MODEL_WRITER / AI_MODEL_FAST. Para trocar de fornecedor: implemente
// um objeto com { json, stream } e registre em PROVIDERS.
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { q } from '../db/pool.js';
import { AppError, log } from '../lib/http.js';

let client = null;
function anthropic() {
  if (!config.ai.apiKey) throw new AppError(503, 'A IA não está configurada no servidor (falta ANTHROPIC_API_KEY). Os dados continuam salvos; configure a chave e tente novamente.');
  if (!client) client = new Anthropic({ apiKey: config.ai.apiKey, maxRetries: config.ai.maxRetries, timeout: config.ai.timeoutMs });
  return client;
}

function friendly(err) {
  if (err instanceof AppError) return err;
  const status = err?.status;
  const name = err?.constructor?.name || '';
  if (name.includes('Timeout')) return new AppError(504, 'O serviço de IA demorou demais para responder. Nada foi perdido; tente novamente.');
  if (name.includes('Connection')) return new AppError(502, 'Falha de conexão com o serviço de IA. Verifique a internet do servidor e tente novamente.');
  if (status === 401 || status === 403) return new AppError(503, 'A chave da API de IA foi recusada. Verifique ANTHROPIC_API_KEY no servidor.');
  if (status === 429) return new AppError(429, 'Limite de uso da IA atingido no momento. Aguarde um minuto e tente novamente.');
  if (status === 529 || status === 503) return new AppError(503, 'O serviço de IA está sobrecarregado. Tente novamente em instantes.');
  if (status === 400) return new AppError(502, `A IA recusou a solicitação: ${err?.error?.error?.message || err.message}`);
  return new AppError(502, 'O serviço de IA retornou um erro inesperado. Tente novamente.');
}

async function record({ userId, task, model, ok, usage, ms, error }) {
  try {
    await q('INSERT INTO ai_calls(user_id, task, model, ok, input_tokens, output_tokens, duration_ms, error) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [userId || null, task, model, ok, usage?.input_tokens ?? null, usage?.output_tokens ?? null, ms, error ? String(error).slice(0, 300) : null]);
  } catch (e) { log('error', 'ai_calls insert failed', { error: e.message }); }
}

// A base de conhecimento (primeiro bloco) é igual em todas as chamadas: fica em cache para reduzir custo e latência.
const systemBlocks = (system) => (Array.isArray(system) ? system : [system]).filter(Boolean).map((text, i) => ({
  type: 'text', text, ...(i === 0 ? { cache_control: { type: 'ephemeral' } } : {}),
}));

function extractText(msg) {
  return (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
}

const anthropicProvider = {
  name: 'anthropic',
  // Resposta estruturada validada por JSON Schema.
  async json({ system, messages, schema, tier = 'writer', maxTokens = 32000, effort }) {
    const model = tier === 'fast' ? config.ai.fastModel : config.ai.writerModel;
    try {
      // Em streaming: os modelos atuais sempre raciocinam antes de responder (e esse raciocínio conta no
      // limite de saída), então as respostas podem ser longas; o streaming evita cortes por tempo de conexão.
      const msg = await anthropic().messages.stream({
        model, max_tokens: maxTokens, system: systemBlocks(system), messages,
        output_config: { format: { type: 'json_schema', schema }, ...(effort && config.ai.useEffort ? { effort } : {}) },
      }).finalMessage();
      if (msg.stop_reason === 'refusal') throw new AppError(422, 'A IA não pôde concluir esta solicitação. Reformule o conteúdo e tente novamente.');
      if (msg.stop_reason === 'max_tokens') throw new AppError(502, 'A resposta da IA ficou longa demais e foi interrompida. Tente novamente com menos conteúdo.');
      const text = extractText(msg);
      let out;
      try { out = JSON.parse(text); } catch { throw new AppError(502, 'A IA retornou uma resposta em formato inválido. Tente novamente.'); }
      return { __meta: { model, usage: msg.usage }, value: out };
    } catch (e) {
      throw friendly(e);
    }
  },
  // Texto livre em streaming (geração do relatório).
  async stream({ system, messages, tier = 'writer', maxTokens = 64000, effort, onText, signal }) {
    const model = tier === 'fast' ? config.ai.fastModel : config.ai.writerModel;
    try {
      const s = anthropic().messages.stream({
        model, max_tokens: maxTokens, system: systemBlocks(system), messages,
        ...(effort && config.ai.useEffort ? { output_config: { effort } } : {}),
      }, { signal });
      s.on('text', (delta) => onText?.(delta));
      const msg = await s.finalMessage();
      if (msg.stop_reason === 'refusal') throw new AppError(422, 'A IA não pôde concluir esta solicitação.');
      return { __meta: { model, usage: msg.usage }, text: extractText(msg), truncated: msg.stop_reason === 'max_tokens' };
    } catch (e) {
      if (signal?.aborted) throw new AppError(499, 'Geração cancelada.');
      throw friendly(e);
    }
  },
  // Um passo do agente: resposta em streaming que pode conter chamadas de ferramentas.
  async agentTurn({ system, messages, tools, maxTokens = 16000, onText, signal }) {
    const model = config.ai.assistantModel;
    try {
      const toolsCached = tools.map((t, i) => (i === tools.length - 1 ? { ...t, cache_control: { type: 'ephemeral' } } : t));
      const s = anthropic().messages.stream({ model, max_tokens: maxTokens, system: systemBlocks(system), messages, tools: toolsCached }, { signal });
      s.on('text', (delta) => onText?.(delta));
      const msg = await s.finalMessage();
      if (msg.stop_reason === 'refusal') throw new AppError(422, 'A IA não pôde concluir esta solicitação.');
      return { __meta: { model, usage: msg.usage }, content: msg.content, stop_reason: msg.stop_reason };
    } catch (e) {
      if (signal?.aborted) throw new AppError(499, 'Interrompido.');
      throw friendly(e);
    }
  },
  async ping() {
    const t0 = Date.now();
    const msg = await anthropic().messages.create({ model: config.ai.fastModel, max_tokens: 2000, messages: [{ role: 'user', content: 'Responda apenas: ok' }] })
      .catch((e) => { throw friendly(e); });
    return { ok: true, model: config.ai.fastModel, ms: Date.now() - t0, reply: extractText(msg).slice(0, 20) };
  },
};

const PROVIDERS = { anthropic: anthropicProvider };

// Envolve qualquer provedor com monitoramento (tempo, tokens, erros) gravado em ai_calls.
function monitored(p) {
  const modelOf = (args, meta) => meta?.model || (args.tier === 'fast' ? config.ai.fastModel : args.tier === 'assistant' ? config.ai.assistantModel : config.ai.writerModel);
  const wrap = (fn) => async (args) => {
    const t0 = Date.now();
    try {
      const r = await fn(args);
      const meta = r?.__meta;
      await record({ userId: args.userId, task: args.task, model: modelOf(args, meta), ok: true, usage: meta?.usage, ms: Date.now() - t0 });
      if (meta) { const { __meta, value, ...rest } = r; return value !== undefined ? value : rest; }
      return r;
    } catch (e) {
      await record({ userId: args.userId, task: args.task, model: modelOf(args), ok: false, ms: Date.now() - t0, error: e.message });
      throw e;
    }
  };
  return { name: p.name, json: wrap(p.json.bind(p)), stream: wrap(p.stream.bind(p)), agentTurn: wrap((a) => p.agentTurn({ ...a, tier: 'assistant' })), ping: p.ping.bind(p) };
}

export async function getProvider() {
  if (config.ai.provider === 'mock') {
    // Apenas para a suíte de testes automatizados (bloqueado em produção em config.js).
    const { mockProvider } = await import('../../tests/mock-provider.js');
    return monitored(mockProvider);
  }
  const p = PROVIDERS[config.ai.provider];
  if (!p) throw new AppError(500, `Provedor de IA desconhecido: ${config.ai.provider}`);
  return monitored(p);
}

export const aiInfo = () => ({ provider: config.ai.provider, configured: config.ai.provider === 'mock' || !!config.ai.apiKey, writerModel: config.ai.writerModel, fastModel: config.ai.fastModel, assistantModel: config.ai.assistantModel });
