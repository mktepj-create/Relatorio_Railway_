// Avaliações antigas preenchidas no próprio formulário (PDF com campos / Word com controles):
// as respostas ficam nos campos, não no texto da página. Aqui elas são lidas dos campos e escritas
// como texto "pergunta → resposta" para a importação e o relatório final usarem.
import { q } from '../../db/pool.js';
import { open } from '../../lib/crypto.js';
import { readPdfForm } from './pdfForm.js';
import { readDocxForm } from './docxForm.js';
import { mapVersion, blockFields } from './library.js';
import { answerFromFile, displayAnswer } from './output.js';

const filled = (v) => v === true || (typeof v === 'string' && v.trim() !== '' && v !== 'Off');

async function readValues(buffer, kind) {
  try {
    if (kind === 'pdf') return (await readPdfForm(buffer)).values || {};
    if (kind === 'docx') return (await readDocxForm(buffer)).values || {};
  } catch { /* arquivo sem formulário legível */ }
  return {};
}

// Documento da biblioteca cujo formulário é o mesmo do arquivo (pelos nomes dos campos).
async function matchVersion(userId, kind, names) {
  const rows = (await q(`SELECT v.*, t.data tdata FROM form_versions v JOIN form_templates t ON t.id=v.template_id
     WHERE v.owner_id=$1 AND v.source_type=$2 AND v.status IN ('aprovado','substituido') ORDER BY v.status='aprovado' DESC, v.version DESC`, [userId, kind])).rows;
  let best = null;
  for (const r of rows) {
    const { tdata, ...rest } = r;
    const v = mapVersion(rest);
    const inv = new Set((v.inventory || []).map((f) => f.name));
    if (!inv.size) continue;
    const cover = names.filter((n) => inv.has(n)).length / names.length;
    const overlap = names.filter((n) => inv.has(n)).length / inv.size;
    const score = cover * 2 + overlap;
    if (cover >= 0.9 && (!best || score > best.score)) best = { v, name: open(tdata).name, score };
  }
  return best;
}

export async function formAnswersText(userId, buffer, kind) {
  if (!['pdf', 'docx'].includes(kind)) return null;
  const values = await readValues(buffer, kind);
  const names = Object.keys(values);
  const set = names.filter((n) => filled(values[n]));
  if (!set.length) return null;
  const m = await matchVersion(userId, kind, names);
  const lines = [];
  if (m) {
    lines.push(`RESPOSTAS PREENCHIDAS NO FORMULÁRIO — ${m.name} (lidas dos campos do arquivo)`);
    let used = 0;
    let section = null;
    for (const b of m.v.blocks || []) {
      if (b.type === 'secao') { section = b.text; continue; }
      if (b.type !== 'pergunta' && b.type !== 'texto_terapeuta') continue;
      if (!blockFields(b).some((f) => filled(values[f]))) continue;
      let a = answerFromFile(b, values);
      if (b.binding?.kind === 'checkboxes' && b.answer_type !== 'multipla_escolha' && Array.isArray(a)) a = a.length === 1 ? a[0] : a;
      const shown = b.binding?.kind === 'date_parts' ? (/\d/.test(String(a || '')) ? String(a) : '') : displayAnswer(b, a);
      if (!shown) continue;
      if (section) { lines.push('', section); section = null; }
      used++;
      lines.push(`${b.number ? `${b.number}. ` : ''}${String(b.text).replace(/\s+/g, ' ').trim()} → ${shown}`);
    }
    if (!used) return null;
    return { lines, matched: m.name, answers: used };
  }
  lines.push('RESPOSTAS PREENCHIDAS NO FORMULÁRIO (campos do arquivo)');
  for (const n of set) lines.push(`${n.replace(/[_]+/g, ' ')}: ${values[n] === true ? 'marcado' : String(values[n]).replace(/\s+/g, ' ').trim()}`);
  return { lines, matched: null, answers: set.length };
}
