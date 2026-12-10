import { q, one } from '../db/pool.js';
import { seal, open } from '../lib/crypto.js';

export function defaultSettings(name = '') {
  return {
    profile: { name, profession: 'Terapeuta Ocupacional', council: '', councilNumber: '', specialties: '', city: '', clinic: '' },
    document: {
      headerText: '', footerText: '', fontFamily: 'Arial', fontSize: 11, lineSpacing: 1.5,
      logoFileId: null, signatureFileId: null, includeSignature: true, includeDateLine: true,
    },
    ai: {
      enabled: true,
      pseudonymize: true,          // nome da criança e dos responsáveis substituídos antes do envio
      childReference: 'primeiro_nome', // primeiro_nome | nome_completo | iniciais | a_crianca
      requireConsent: false,       // bloqueia IA para crianças sem consentimento registrado
    },
    retention: { years: 5 },
    reassessmentMonths: 6,
    assistant: {
      name: 'Íris',
      addressAs: name ? name.split(' ')[0] : '',   // como a assistente chama a terapeuta
      formality: 1,        // 0 descontraída · 1 equilibrada · 2 formal
      humor: 1,            // 0 nenhum · 1 sutil · 2 leve
      pseudonymizeNames: true,
      voice: { stt: 'browser', tts: 'browser', browserVoice: '', serverVoice: 'coral', rate: 1.05, volume: 1, speakReplies: true, preferLocal: true },
      continuous: { wakeWord: true, followUpSeconds: 12, autoOffMinutes: 10 },
      proactive: { briefing: true, spokenGreeting: false, browserNotifications: false, quietStart: '20:00', quietEnd: '07:00', maxPerDay: 6, staleDraftDays: 3, reassessmentDays: 15 },
      learning: { fromEdits: true, autoApplyAfter: 0 }, // 0 = sempre pedir confirmação
    },
  };
}

function merge(base, over) {
  if (!over || typeof over !== 'object' || Array.isArray(over)) return over ?? base;
  const out = { ...base };
  for (const k of Object.keys(over)) {
    out[k] = base && typeof base[k] === 'object' && !Array.isArray(base[k]) ? merge(base[k], over[k]) : over[k];
  }
  return out;
}

export async function getSettings(userId) {
  const row = await one('SELECT data FROM settings WHERE user_id=$1', [userId]);
  return merge(defaultSettings(), row ? open(row.data) : {});
}

export async function saveSettings(userId, data) {
  await q(`INSERT INTO settings(user_id, data) VALUES ($1,$2)
           ON CONFLICT (user_id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()`, [userId, seal(data)]);
}

export async function updateSettings(userId, patch) {
  const cur = await getSettings(userId);
  const next = merge(cur, patch);
  await saveSettings(userId, next);
  return next;
}
