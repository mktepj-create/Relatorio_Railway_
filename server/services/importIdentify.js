// Identificação local (sem IA) da criança, datas e responsáveis num documento importado,
// e pseudonimização do texto antes de qualquer envio à IA.
import { normalizeForCompare } from './importExtract.js';

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'e', 'di', 'du', 'del', 'van', 'von']);
const MONTHS = { janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
  jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };

const pad = (n) => String(n).padStart(2, '0');
function validISO(y, m, d) {
  if (y < 100) y += y > 50 ? 1900 : 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 1990 || y > 2100) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

// Todas as datas reconhecidas num trecho, com o texto exato em que aparecem.
export function findDates(text) {
  const out = [];
  const s = String(text || '');
  for (const m of s.matchAll(/\b(\d{1,2})\s*[/.\-]\s*(\d{1,2})\s*[/.\-]\s*(\d{2,4})\b/g)) {
    const iso = validISO(Number(m[3]), Number(m[2]), Number(m[1]));
    if (iso) out.push({ iso, raw: m[0], index: m.index });
  }
  for (const m of s.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const iso = validISO(Number(m[1]), Number(m[2]), Number(m[3]));
    if (iso) out.push({ iso, raw: m[0], index: m.index });
  }
  for (const m of s.matchAll(/\b(\d{1,2})(?:º|°)?\s+de\s+([A-Za-zçÇãÃ]+)\s+de\s+(\d{4})\b/gi)) {
    const mo = MONTHS[norm(m[2])];
    const iso = mo && validISO(Number(m[3]), mo, Number(m[1]));
    if (iso) out.push({ iso, raw: m[0], index: m.index });
  }
  return out.sort((a, b) => a.index - b.index);
}

// "Rótulo: valor" (também em tabelas: "Rótulo | valor").
// Valor "vazio" num formulário: linhas, traços, "não informado", "a confirmar"...
export const BLANK = /^(?:[_.\-–—\s*/x]*|n\/?a|nd|s\/?i|sem informa[çc][ãa]o|n[ãa]o informad[oa]|n[ãa]o consta|a (?:confirmar|definir|preencher)|\?+|\(\s*\))$/i;
const looksLabel = (t) => /^\s*[\p{L}][\p{L} ./()º°-]{1,40}:\s*/u.test(t);

// "Rótulo: valor" (também em tabelas: "Rótulo | valor"). Campo em branco no documento fica como em branco
// (e é registrado em "blank"), em vez de "roubar" o conteúdo da linha ou célula seguinte.
function labeled(lines, labelRe, blanks) {
  const hits = [];
  lines.forEach((line, i) => {
    const parts = line.split(/\s*\|\s*/);
    for (let k = 0; k < parts.length; k++) {
      const p = parts[k];
      const m = p.match(new RegExp(`^\\s*(?:${labelRe})\\s*[:\\-–]?\\s*(.*)$`, 'i'));
      if (!m) continue;
      let value = m[1].trim();
      const hasColon = /:\s*/.test(p.slice(0, p.length - m[1].length));
      if (!value && parts[k + 1] && !looksLabel(parts[k + 1])) value = parts[k + 1].trim();
      if (!value && !hasColon && parts.length === 1 && lines[i + 1] && lines[i + 1].length < 80 && !looksLabel(lines[i + 1]) && !lines[i + 1].includes('|')) value = lines[i + 1].trim();
      if (value && BLANK.test(value)) value = '';
      if (value) hits.push({ line: i, value });
      else if (blanks) blanks.push({ line: i, label: p.split(':')[0].trim() });
    }
  });
  return hits;
}

const NAME_LABEL = '(?:nome\\s+(?:completo\\s+)?(?:da\\s+crian[çc]a|do\\s+paciente|da\\s+paciente|do\\s+cliente)?|nome|paciente|crian[çc]a|cliente|avaliando)';
const BIRTH_LABEL = '(?:data\\s+de\\s+nascimento|nascimento|nascido\\s+em|nascida\\s+em|d\\.?\\s*n\\.?|dn)';
const EVAL_LABEL = '(?:data\\s+da\\s+avalia[çc][ãa]o|data\\s+da\\s+reavalia[çc][ãa]o|data\\s+do\\s+relat[óo]rio|data\\s+do\\s+documento|avaliado\\s+em|avaliada\\s+em|per[íi]odo\\s+(?:de\\s+|da\\s+)?avalia[çc][ãa]o|data\\s+de\\s+emiss[ãa]o|data)';
const GUARD_LABEL = '(m[ãa]e|pai|respons[áa]vel(?:\\s+legal)?|respons[áa]veis|genitora|genitor|av[óô]|tia|tio|filia[çc][ãa]o)';

const cleanName = (v) => v.replace(/\s*(?:[-–,;(]|\bidade\b|\bdata\b|\bnasc|\bsexo\b|\bdn\b|\btel|\bcel|\bwhats).*$/i, '').replace(/[^\p{L}\s'.-]/gu, '').replace(/\s+/g, ' ').trim();
const looksLikeName = (v) => v.length >= 3 && v.length <= 80 && /^[\p{Lu}]/u.test(v) && v.split(' ').length <= 8 && !/\b(anos|meses|terapia|avalia|relat|ocupacional)\b/i.test(v);

export function identifyLocally(lines) {
  const blanks = [];
  const nameHits = labeled(lines, NAME_LABEL, blanks).map((h) => ({ ...h, value: cleanName(h.value) })).filter((h) => looksLikeName(h.value));
  const birthHits = labeled(lines, BIRTH_LABEL, blanks).map((h) => ({ ...h, date: findDates(h.value)[0] })).filter((h) => h.date);
  const evalHits = labeled(lines, EVAL_LABEL).map((h) => ({ ...h, date: findDates(h.value)[0] })).filter((h) => h.date && !birthHits.some((b) => b.line === h.line && b.date.iso === h.date.iso));
  const guardians = [];
  lines.forEach((line, i) => {
    for (const part of line.split(/\s*\|\s*/)) {
      const m = part.match(new RegExp(`^\\s*${GUARD_LABEL}\\s*[:\\-–]\\s*(.+)$`, 'i'));
      if (!m) continue;
      const rel = norm(m[1]).replace(/\s+legal/, '');
      for (const raw of m[2].split(/\s+e\s+|;|,|\//)) {
        const n = cleanName(raw);
        const paren = norm((raw.match(/\(([\p{L} ]{3,})\)/u) || [])[1] || '');
        const r = paren || rel;
        const relation = /^(mae|genitora)\b/.test(r) ? 'mãe' : /^(pai|genitor)\b/.test(r) ? 'pai' : /^av[oó]/.test(r) ? r : /^ti[ao]\b/.test(r) ? r : paren || 'responsável';
        const phone = (line.match(/\(?\d{2}\)?\s*9?\d{4}[-\s]?\d{4}/) || [])[0] || '';
        if (looksLikeName(n) && !guardians.some((g) => norm(g.name) === norm(n))) guardians.push({ name: n, relation, phone, line: i });
      }
    }
  });
  // Data do documento: rótulo explícito; senão a linha de local e data no fechamento ("Campinas, 3 de maio de 2024").
  let assessmentDate = evalHits[0] ? { iso: evalHits[0].date.iso, raw: evalHits[0].date.raw, line: evalHits[0].line, how: 'rótulo' } : null;
  if (!assessmentDate) {
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 25); i--) {
      if (/^\s*[\p{L}\s.'-]{2,40},\s*\d{1,2}/u.test(lines[i])) {
        const d = findDates(lines[i])[0];
        if (d && !birthHits.some((b) => b.date.iso === d.iso)) { assessmentDate = { iso: d.iso, raw: d.raw, line: i, how: 'linha de local e data' }; break; }
      }
    }
  }
  // Outros dados cadastrais que costumam estar na identificação.
  const firstVal = (re, max = 200) => { const h = labeled(lines, re, blanks)[0]; return h ? h.value.replace(/\s+/g, ' ').trim().slice(0, max) : ''; };
  const school = firstVal('(?:escola|institui[çc][ãa]o\\s+de\\s+ensino|col[ée]gio|creche)', 160).replace(/\s*[-–|].*(s[ée]rie|ano|turma).*$/i, '');
  const diagnosis = firstVal('(?:diagn[óo]stico(?:\\s+(?:m[ée]dico|informado|cl[íi]nico))?|hip[óo]tese\\s+diagn[óo]stica|cid(?:-?10)?)', 300);
  const sexRaw = firstVal('(?:sexo|g[êe]nero)', 30).toLowerCase();
  const sex = /^f|femin/.test(sexRaw) ? 'Feminino' : /^m|mascul/.test(sexRaw) ? 'Masculino' : '';
  const startHit = labeled(lines, '(?:in[íi]cio\\s+(?:do\\s+)?(?:acompanhamento|atendimento|tratamento|terapia)|data\\s+de\\s+in[íi]cio|em\\s+atendimento\\s+desde)', blanks).map((h) => findDates(h.value)[0]).find(Boolean);
  const frequency = firstVal('(?:frequ[êe]ncia(?:\\s+(?:dos\\s+)?atendimentos?)?)', 120);
  const phones = labeled(lines, '(?:telefone|celular|whats(?:app)?|contato)').map((h) => (h.value.match(/\(?\d{2}\)?\s*9?\d{4}[-\s]?\d{4}/) || [])[0]).filter(Boolean);
  return {
    startDate: startHit?.iso || '',
    frequency: frequency.length >= 3 ? frequency : '',
    phones,
    blank: [...new Set(blanks.map((b) => b.label))].slice(0, 20),
    school: school.length >= 3 ? school : '',
    diagnosis: diagnosis.length >= 2 ? diagnosis : '',
    sex,
    childName: nameHits[0]?.value || '',
    childNameLine: nameHits[0]?.line ?? null,
    birthDate: birthHits[0] ? { iso: birthHits[0].date.iso, raw: birthHits[0].date.raw, line: birthHits[0].line } : null,
    assessmentDate,
    guardians,
    allDates: findDates(lines.join('\n')).map((d) => d.iso),
  };
}

// Pontua as crianças já cadastradas pela semelhança com o que foi encontrado no documento.
export function matchPatients(patients, text, local) {
  const nt = ` ${normalizeForCompare(text)} `;
  const lname = normalizeForCompare(local.childName);
  const out = [];
  for (const p of patients) {
    const reasons = [];
    let score = 0;
    const full = normalizeForCompare(p.name);
    const tokens = full.split(' ').filter((t) => t.length >= 2 && !STOP.has(t));
    if (full && lname && lname === full) { score += 80; reasons.push('nome idêntico ao do documento'); }
    else if (full && nt.includes(` ${full} `)) { score += 65; reasons.push('nome completo aparece no documento'); }
    else if (tokens.length >= 2 && lname) {
      const lt = new Set(lname.split(' '));
      const common = tokens.filter((t) => lt.has(t)).length;
      if (common >= 2 && lt.has(tokens[0])) { score += 50; reasons.push('nome e sobrenome coincidem'); }
      else if (common === 1 && lt.has(tokens[0])) { score += 20; reasons.push('apenas o primeiro nome coincide'); }
    } else if (tokens.length >= 2 && nt.includes(` ${tokens[0]} `) && nt.includes(` ${tokens[tokens.length - 1]} `)) { score += 35; reasons.push('nome e sobrenome aparecem no documento'); }
    if (p.birthDate && local.birthDate?.iso === p.birthDate) { score += 40; reasons.push('data de nascimento igual'); }
    else if (p.birthDate && local.birthDate?.iso && local.birthDate.iso !== p.birthDate) { score -= 40; reasons.push('data de nascimento diferente'); }
    if (p.identifier && p.identifier.length >= 3 && nt.includes(` ${normalizeForCompare(p.identifier)} `)) { score += 30; reasons.push('identificação aparece no documento'); }
    if (score >= 35) out.push({ id: p.id, name: p.name || p.identifier, birthDate: p.birthDate || null, score, confidence: score >= 100 ? 'alta' : score >= 60 ? 'média' : 'baixa', reasons });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 4);
}

// Troca nomes da criança e responsáveis e a data de nascimento por marcadores.
export function buildPseudo({ childNames = [], guardianNames = [], birthDates = [], school = '', others = [] }) {
  // Nomes completos de todos primeiro; depois partes (sobrenome compartilhado fica com a criança, sem "comer" o nome da mãe).
  const fulls = [];
  const parts = [];
  const childParts = new Set();
  const add = (full, token, isChild) => {
    const f = String(full || '').trim();
    if (f.length < 3) return;
    fulls.push([new RegExp(`(?<![\\p{L}])${esc(f)}(?![\\p{L}])`, 'giu'), token, f.length]);
    for (const part of f.split(/\s+/).filter((w) => w.length >= 3 && !STOP.has(w.toLowerCase()))) {
      if (isChild) childParts.add(part.toLowerCase());
      else if (childParts.has(part.toLowerCase())) continue;
      parts.push([new RegExp(`(?<![\\p{L}])${esc(part)}(?![\\p{L}])`, 'giu'), token, part.length]);
    }
  };
  childNames.forEach((n) => add(n, '[CRIANÇA]', true));
  guardianNames.forEach((n, i) => add(n, `[RESPONSÁVEL ${i + 1}]`, false));
  others.forEach(([n, token]) => add(n, token, false));
  const rules = [...fulls.sort((a, b) => b[2] - a[2]), ...parts.sort((a, b) => b[2] - a[2])].map(([re, tok]) => [re, tok]);
  if (school && school.trim().length >= 4) rules.push([new RegExp(esc(school.trim()), 'gi'), '[ESCOLA]']);
  const dateRules = [];
  for (const iso of birthDates.filter(Boolean)) {
    const [y, m, d] = iso.split('-');
    const yy = y.slice(2);
    const dd = String(Number(d)), mm = String(Number(m));
    for (const f of [`${d}/${m}/${y}`, `${dd}/${mm}/${y}`, `${d}/${m}/${yy}`, `${d}.${m}.${y}`, `${d}-${m}-${y}`, iso]) dateRules.push([new RegExp(esc(f), 'g'), '[DATA DE NASCIMENTO]']);
  }
  const encode = (t) => {
    let s = String(t || '');
    for (const [re, tok] of dateRules) s = s.replace(re, tok);
    for (const [re, tok] of rules) s = s.replace(re, tok);
    return s.replace(/(\[CRIANÇA\])(\s+\[CRIANÇA\])+/g, '[CRIANÇA]').replace(/(\[RESPONSÁVEL (\d)\])(\s+\[RESPONSÁVEL \2\])+/g, '$1');
  };
  return { encode };
}
