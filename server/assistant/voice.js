// Voz no servidor (opcional): transcrição (OpenAI) e síntese (OpenAI ou ElevenLabs).
// Sem chaves configuradas, a interface usa o reconhecimento e a síntese do próprio navegador.
import { config } from '../config.js';
import { AppError } from '../lib/http.js';

export const OPENAI_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse'];

export function voiceInfo() {
  const v = config.voice;
  return {
    server_stt: !!v.openaiKey,
    server_tts: !!(v.elevenKey && v.elevenVoiceId) || !!v.openaiKey,
    tts_provider: v.elevenKey && v.elevenVoiceId ? 'elevenlabs' : v.openaiKey ? 'openai' : null,
    voices: v.elevenKey && v.elevenVoiceId ? ['elevenlabs'] : v.openaiKey ? OPENAI_VOICES : [],
  };
}

const fail = (svc, status, body) => {
  if (status === 401 || status === 403) return new AppError(503, `A chave do serviço de voz (${svc}) foi recusada. Verifique a configuração do servidor.`);
  if (status === 429) return new AppError(429, 'Limite do serviço de voz atingido. Tente novamente em instantes.');
  return new AppError(502, `O serviço de voz (${svc}) não respondeu como esperado${body ? `: ${String(body).slice(0, 160)}` : '.'}`);
};

export async function transcribe(buffer, mime = 'audio/webm') {
  if (!config.voice.openaiKey) throw new AppError(503, 'Reconhecimento de voz no servidor não configurado (OPENAI_API_KEY). Use o reconhecimento do navegador.');
  if (!buffer?.length) throw new AppError(400, 'Áudio vazio.');
  const ext = mime.includes('mp4') ? 'mp4' : mime.includes('ogg') ? 'ogg' : mime.includes('wav') ? 'wav' : 'webm';
  const fd = new FormData();
  fd.append('file', new Blob([buffer], { type: mime }), `fala.${ext}`);
  fd.append('model', config.voice.sttModel);
  fd.append('language', 'pt');
  fd.append('response_format', 'json');
  let res;
  try {
    res = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${config.voice.openaiKey}` }, body: fd, signal: AbortSignal.timeout(30000) });
  } catch { throw new AppError(502, 'Falha de conexão com o serviço de transcrição.'); }
  if (!res.ok) throw fail('OpenAI', res.status, await res.text().catch(() => ''));
  const data = await res.json();
  return String(data.text || '').trim();
}

export async function speak(text, { voice } = {}) {
  const t = String(text || '').trim().slice(0, 1500);
  if (!t) throw new AppError(400, 'Texto vazio.');
  const v = config.voice;
  if (v.elevenKey && v.elevenVoiceId) {
    let res;
    try {
      res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(v.elevenVoiceId)}?output_format=mp3_44100_64`, {
        method: 'POST', headers: { 'xi-api-key': v.elevenKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify({ text: t, model_id: v.elevenModel, language_code: 'pt' }), signal: AbortSignal.timeout(30000),
      });
    } catch { throw new AppError(502, 'Falha de conexão com o serviço de voz.'); }
    if (!res.ok) throw fail('ElevenLabs', res.status, await res.text().catch(() => ''));
    return Buffer.from(await res.arrayBuffer());
  }
  if (v.openaiKey) {
    let res;
    try {
      res = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST', headers: { Authorization: `Bearer ${v.openaiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: v.ttsModel, voice: OPENAI_VOICES.includes(voice) ? voice : 'nova', input: t, response_format: 'mp3',
          instructions: 'Voz feminina, falando português do Brasil com sotaque brasileiro natural. Tom caloroso, acolhedor e humano, como uma colega conversando: entonação variada, pausas naturais, sorriso na voz, sem soar robótica nem de locução.' }),
        signal: AbortSignal.timeout(30000),
      });
    } catch { throw new AppError(502, 'Falha de conexão com o serviço de voz.'); }
    if (!res.ok) throw fail('OpenAI', res.status, await res.text().catch(() => ''));
    return Buffer.from(await res.arrayBuffer());
  }
  throw new AppError(503, 'Voz no servidor não configurada. Use as vozes do navegador.');
}
