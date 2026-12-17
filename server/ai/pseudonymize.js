// Pseudonimização antes do envio à IA: o nome da criança nunca é enviado; com a opção ativa, nomes de
// responsáveis e da escola também são substituídos. Os marcadores são revertidos na volta.

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ARTICLES = { mãe: 'a mãe', mae: 'a mãe', pai: 'o pai', avó: 'a avó', avo: 'o avô', avô: 'o avô', tia: 'a tia', tio: 'o tio', madrasta: 'a madrasta', padrasto: 'o padrasto', irmã: 'a irmã', irmão: 'o irmão' };

function initials(name) {
  return name.split(/\s+/).filter((w) => w.length > 2 || /^[A-ZÁÉÍÓÚ]/.test(w)).map((w) => `${w[0].toUpperCase()}.`).join('');
}

export function makePseudo(patient, settings) {
  const full = (patient?.name || '').trim();
  const first = full.split(/\s+/)[0] || '';
  const enc = [];
  const dec = [];
  const childRef = settings?.ai?.childReference || 'primeiro_nome';
  const realChild = !full ? (patient?.identifier || 'a criança')
    : childRef === 'nome_completo' ? full : childRef === 'iniciais' ? initials(full) : childRef === 'a_crianca' ? 'a criança' : first;

  // Ordem importa: nomes completos de todos primeiro (criança e responsáveis), depois partes de nomes.
  // Assim "Ana Souza" (mãe) não vira "Ana [CRIANÇA]" quando a criança também é "Souza".
  const partsChild = [];
  const childParts = new Set();
  if (full) {
    enc.push([new RegExp(`(?<![\\p{L}])${esc(full)}(?![\\p{L}])`, 'giu'), '[CRIANÇA]']);
    for (const part of full.split(/\s+/).filter((w) => w.length >= 3).sort((a, b) => b.length - a.length)) {
      childParts.add(part.toLowerCase());
      partsChild.push([new RegExp(`(?<![\\p{L}])${esc(part)}(?![\\p{L}])`, 'giu'), '[CRIANÇA]']);
    }
  }
  const partsGuardian = [];
  if (settings?.ai?.pseudonymize !== false) {
    (patient?.guardians || []).forEach((g, i) => {
      const n = (g.name || '').trim();
      if (n.length < 3) return;
      const token = `[RESPONSÁVEL ${i + 1}]`;
      enc.push([new RegExp(`(?<![\\p{L}])${esc(n)}(?![\\p{L}])`, 'giu'), token]);
      const gFirst = n.split(/\s+/)[0];
      if (gFirst.length >= 3 && !childParts.has(gFirst.toLowerCase())) partsGuardian.push([new RegExp(`(?<![\\p{L}])${esc(gFirst)}(?![\\p{L}])`, 'giu'), token]);
      const rel = (g.relation || '').trim().toLowerCase();
      dec.push([token, ARTICLES[rel] || (rel ? `o(a) ${rel}` : 'o(a) responsável')]);
    });
  }
  enc.push(...partsChild, ...partsGuardian);
  if (settings?.ai?.pseudonymize !== false && patient?.school && patient.school.trim().length >= 4) enc.push([new RegExp(esc(patient.school.trim()), 'gi'), '[ESCOLA]']);

  const encode = (text) => {
    if (typeof text !== 'string' || !text) return text;
    let t = text;
    for (const [re, token] of enc) t = t.replace(re, token);
    return t.replace(/(\[CRIANÇA\])(\s+\[CRIANÇA\])+/g, '[CRIANÇA]');
  };

  const encodeDeep = (v) => {
    if (typeof v === 'string') return encode(v);
    if (Array.isArray(v)) return v.map(encodeDeep);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encodeDeep(x)]));
    return v;
  };

  const decode = (text) => {
    if (typeof text !== 'string' || !text) return text;
    let t = text;
    const bd = patient?.birthDate ? patient.birthDate.split('-').reverse().join('/') : 'data de nascimento não informada';
    const all = [...dec, ['[CRIANÇA]', realChild], ['[ESCOLA]', patient?.school || 'a escola'], ['[DATA DE NASCIMENTO]', bd]];
    for (const [token, real] of all) {
      // Início de frase recebe maiúscula (ex.: "A criança apresentou", "A mãe relatou").
      t = t.replace(new RegExp(`(^|[.!?]\\s+|\\n\\s*)${esc(token)}`, 'g'), (_m, pre) => pre + cap(real));
      t = t.split(token).join(real);
    }
    return t;
  };

  const decodeDeep = (v) => {
    if (typeof v === 'string') return decode(v);
    if (Array.isArray(v)) return v.map(decodeDeep);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decodeDeep(x)]));
    return v;
  };

  return { encode, encodeDeep, decode, decodeDeep, childRef: realChild };
}

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
