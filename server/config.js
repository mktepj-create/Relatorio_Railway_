// Configuração central — todas as variáveis de ambiente passam por aqui.
import crypto from 'node:crypto';

const env = process.env;
const isProd = env.NODE_ENV === 'production';

function required(name) {
  const v = env[name];
  if (!v) throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  return v;
}

function parseKey(raw) {
  // Aceita 64 caracteres hex, base64 de 32 bytes ou qualquer segredo com 32+ caracteres (derivado por SHA-256).
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  const b64 = Buffer.from(raw, 'base64');
  if (/^[A-Za-z0-9+/]{43}=?$/.test(raw) && b64.length === 32) return b64;
  if (raw.length >= 32) return crypto.createHash('sha256').update(raw, 'utf8').digest();
  throw new Error('ENCRYPTION_KEY muito curta: use pelo menos 32 caracteres aleatórios (ex.: openssl rand -hex 32).');
}

let encryptionKey;
if (env.ENCRYPTION_KEY) {
  encryptionKey = parseKey(env.ENCRYPTION_KEY);
} else if (!isProd) {
  // Somente desenvolvimento: chave derivada fixa para não perder dados locais entre reinícios.
  encryptionKey = crypto.createHash('sha256').update('dev-only-key-nao-usar-em-producao').digest();
  console.warn('[config] ENCRYPTION_KEY ausente — usando chave de desenvolvimento.');
} else {
  required('ENCRYPTION_KEY');
}

const aiProvider = env.AI_PROVIDER || 'anthropic';
if (isProd && aiProvider === 'mock') {
  throw new Error('AI_PROVIDER=mock é permitido apenas em testes, nunca em produção.');
}

export const config = {
  isProd,
  port: Number(env.PORT || 3000),
  databaseUrl: isProd ? required('DATABASE_URL') : (env.DATABASE_URL || 'postgres://postgres@localhost:5432/toapp'),
  databaseSsl: env.DATABASE_SSL === 'true',
  encryptionKey,
  setupCode: env.SETUP_CODE || (isProd ? null : 'dev'),
  sessionHours: Number(env.SESSION_HOURS || 12),
  idleMinutes: Number(env.SESSION_IDLE_MINUTES || 240),
  trustProxy: env.TRUST_PROXY !== 'false',
  publicUrl: (env.PUBLIC_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '')).replace(/\/$/, ''),  // endereço usado nos links enviados aos responsáveis
  ai: {
    provider: aiProvider,
    apiKey: env.ANTHROPIC_API_KEY || '',
    // Modelo de redação (relatórios, análise, revisão) e modelo ágil (chat, estrutura de modelos).
    writerModel: env.AI_MODEL_WRITER || 'claude-opus-5-5',
    fastModel: env.AI_MODEL_FAST || 'claude-sonnet-5-5',
    // Modelo da assistente conversacional (prioriza baixa latência na conversa por voz).
    assistantModel: env.AI_MODEL_ASSISTANT || env.AI_MODEL_FAST || 'claude-sonnet-5-5',
    timeoutMs: Number(env.AI_TIMEOUT_MS || 600000),
    maxRetries: Number(env.AI_MAX_RETRIES || 3),
    // Nível de esforço do modelo nas tarefas de análise e redação (desative com AI_USE_EFFORT=false se o modelo não suportar).
    useEffort: env.AI_USE_EFFORT !== 'false',
  },
  // Voz no servidor (opcional). Sem chaves, a voz usa os recursos do navegador.
  voice: {
    openaiKey: env.OPENAI_API_KEY || '',
    sttModel: env.STT_MODEL || 'gpt-4o-mini-transcribe',
    ttsModel: env.TTS_MODEL || 'gpt-4o-mini-tts',
    elevenKey: env.ELEVENLABS_API_KEY || '',
    elevenVoiceId: env.ELEVENLABS_VOICE_ID || '',
    elevenModel: env.ELEVENLABS_MODEL || 'eleven_flash_v2_5',
  },
  sofficePath: env.SOFFICE_PATH || 'soffice',
  pdftoppmPath: env.PDFTOPPM_PATH || 'pdftoppm',
  maxUploadMb: Number(env.MAX_UPLOAD_MB || 20),
};
