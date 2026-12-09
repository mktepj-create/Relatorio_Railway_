// Registro de crianças da terapeuta para a conversa com a assistente.
// Nomes falados ou digitados viram marcadores estáveis antes de ir à IA ([CRIANÇA:a3f9]) e voltam a ser
// nomes na tela e na voz. Também resolve referências ("o Pedro", marcador, id) para o prontuário correto.
import { q } from '../db/pool.js';
import { open } from '../lib/crypto.js';
import { ageAt } from '../../shared/schema.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
const wordRe = (w) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(w)}(?![\\p{L}\\p{N}])`, 'giu');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function loadRegistry(userId, settings) {
  const rows = (await q('SELECT id, status, data, created_at FROM patients WHERE owner_id=$1', [userId])).rows;
  const pseudo = settings?.assistant?.pseudonymizeNames !== false;
  const entries = rows.map((r) => {
    const d = open(r.data);
    const name = (d.name || '').trim();
    const parts = name.split(/\s+/).filter(Boolean);
    return {
      id: r.id, status: r.status, name, identifier: d.identifier || '', first: parts[0] || '', last: parts.length > 1 ? parts[parts.length - 1] : '',
      age: ageAt(d.birthDate)?.text || null, birthDate: d.birthDate, guardians: (d.guardians || []).filter((g) => g.name?.trim()), school: d.school || '',
      nextReassessment: d.nextReassessment || null, frequency: d.frequency || '', schedule: d.schedule || [], diagnosis: d.diagnosis || '', startDate: d.startDate || null, createdDate: r.created_at.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }),
    };
  });
  // Códigos curtos e únicos derivados do id.
  for (let len = 4; len <= 12; len += 2) {
    const codes = entries.map((e) => e.id.replace(/-/g, '').slice(0, len));
    if (new Set(codes).size === codes.length) { entries.forEach((e, i) => { e.code = codes[i]; }); break; }
  }
  const byCode = new Map(entries.map((e) => [e.code, e]));
  const byId = new Map(entries.map((e) => [e.id, e]));

  // Variações de nome → crianças (para detectar ambiguidades como dois "Pedro").
  const variants = new Map();
  const addVar = (v, e) => { const k = norm(v); if (k.length < 3) return; if (!variants.has(k)) variants.set(k, { text: v, ids: new Set() }); variants.get(k).ids.add(e.id); };
  for (const e of entries) {
    if (!e.name) continue;
    addVar(e.name, e);
    if (e.first && e.last) addVar(`${e.first} ${e.last}`, e);
    if (e.first) addVar(e.first, e);
  }
  const firstCount = {};
  for (const e of entries) if (e.first) firstCount[norm(e.first)] = (firstCount[norm(e.first)] || 0) + 1;

  const token = (e) => `[CRIANÇA:${e.code}]`;
  const display = (e) => {
    if (!e.name) return e.identifier || 'criança sem nome';
    return firstCount[norm(e.first)] > 1 && e.last ? `${e.first} ${e.last[0]}.` : e.first;
  };
  const label = (e) => (pseudo ? token(e) : display(e));

  const guardianTokens = [];
  for (const e of entries) e.guardians.forEach((g, i) => {
    const n = g.name.trim();
    guardianTokens.push({ token: `[RESPONSÁVEL:${e.code}-${i + 1}]`, name: n, first: n.split(/\s+/)[0], relation: g.relation || 'responsável' });
  });

  const sortedVariants = [...variants.values()].sort((a, b) => b.text.length - a.text.length);

  function encode(text) {
    if (!pseudo || typeof text !== 'string' || !text) return text;
    let t = text;
    for (const v of sortedVariants) {
      const ids = [...v.ids];
      const rep = ids.length === 1 ? token(byId.get(ids[0])) : `[CRIANÇAS:${ids.map((id) => byId.get(id).code).join('|')}]`;
      t = t.replace(wordRe(v.text), rep);
    }
    for (const g of guardianTokens) {
      t = t.replace(wordRe(g.name), g.token);
      if (g.first.length >= 3 && !variants.has(norm(g.first))) t = t.replace(wordRe(g.first), g.token);
    }
    return t;
  }

  function decode(text) {
    if (typeof text !== 'string' || !text) return text;
    return text
      .replace(/\[CRIANÇA:([0-9a-f]+)\]/g, (m, c) => (byCode.has(c) ? display(byCode.get(c)) : 'criança'))
      .replace(/\[CRIANÇAS:([0-9a-f|]+)\]/g, (m, cs) => cs.split('|').map((c) => (byCode.has(c) ? display(byCode.get(c)) : '?')).join(' ou '))
      .replace(/\[RESPONSÁVEL:([0-9a-f]+)-(\d+)\]/g, (m, c, i) => guardianTokens.find((g) => g.token === m)?.name || 'responsável');
  }

  const deep = (fn) => function walk(v) {
    if (typeof v === 'string') return fn(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };

  // Resolve uma referência a criança: marcador, id, código ou nome (com tolerância a acentos).
  function resolve(ref) {
    const r = String(ref || '').trim();
    if (!r) return { error: 'Criança não informada.' };
    const tk = r.match(/^\[CRIANÇA:([0-9a-f]+)\]$/);
    if (tk) return byCode.has(tk[1]) ? { patient: byCode.get(tk[1]) } : { error: 'Marcador de criança desconhecido.' };
    const many = r.match(/^\[CRIANÇAS:([0-9a-f|]+)\]$/);
    if (many) return { candidates: many[1].split('|').map((c) => byCode.get(c)).filter(Boolean) };
    if (UUID.test(r)) return byId.has(r) ? { patient: byId.get(r) } : { error: 'Criança não encontrada.' };
    if (byCode.has(r)) return { patient: byCode.get(r) };
    const n = norm(r);
    const exact = entries.filter((e) => norm(e.name) === n || norm(e.identifier) === n);
    if (exact.length === 1) return { patient: exact[0] };
    const partial = entries.filter((e) => norm(e.name).includes(n) || (n.length >= 3 && norm(e.first) === n) || norm(e.identifier) === n);
    if (partial.length === 1) return { patient: partial[0] };
    if (partial.length > 1) return { candidates: partial };
    return { error: `Nenhuma criança encontrada para "${pseudo ? encode(r) : r}".` };
  }

  // Nomes presentes num texto (para impedir que dados de crianças entrem na memória da assistente).
  function containsPatientName(text) {
    if (/\[CRIANÇAS?:|\[RESPONSÁVEL:/.test(text)) return true;
    return entries.some((e) => [e.name, e.first].filter((x) => x && x.length >= 3).some((x) => wordRe(x).test(text)));
  }

  return { entries, byId, pseudo, label, display, token, encode, decode, encodeDeep: deep(encode), decodeDeep: deep(decode), resolve, containsPatientName };
}

// Decodificação incremental: segura marcadores quebrados entre pedaços do streaming.
export function streamDecoder(decode) {
  let buf = '';
  return {
    push(delta) {
      buf += delta;
      const open = buf.lastIndexOf('[');
      if (open >= 0 && buf.indexOf(']', open) < 0 && buf.length - open < 40) {
        const out = buf.slice(0, open);
        buf = buf.slice(open);
        return decode(out);
      }
      const out = buf;
      buf = '';
      return decode(out);
    },
    flush() { const out = buf; buf = ''; return decode(out); },
  };
}
