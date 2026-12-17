// Documentos oficiais fixos: instalados uma vez a partir de um pacote (.zip) e mantidos como modelos permanentes.
// A estrutura (perguntas, alternativas, ligação com os campos) já vem conferida no pacote; aqui ela é validada
// contra o próprio arquivo antes de entrar na biblioteca. Nada do pacote fica no código-fonte.
import JSZip from 'jszip';
import { q, one, tx } from '../../db/pool.js';
import { seal, open, sha256 } from '../../lib/crypto.js';
import { AppError } from '../../lib/http.js';
import { saveFile } from '../repo.js';
import { inspectPdfForm, blankPdfForm } from './pdfForm.js';
import { inspectDocxForm, blankDocxForm } from './docxForm.js';
import { pdfPagesText } from './pageText.js';
import { auditExtraction, squash, loadVersion } from './library.js';

export const PACK_FORMAT = 'to-documentos-oficiais';
export const RECIPIENTS = { familia: 'Mãe / responsável', escola: 'Escola (professor/a)' };
const TYPES = ['secao', 'subtitulo', 'instrucao', 'pergunta', 'observacao', 'texto_terapeuta'];
const KINDS = ['radio', 'checkboxes', 'checkbox', 'text', 'date_parts', 'text_lines', 'none'];

const bad = (m) => new AppError(400, m);
const str = (v, max = 5000) => String(v ?? '').slice(0, max);

function cleanBlock(b, i) {
  if (!TYPES.includes(b.type)) throw bad(`Bloco ${i + 1}: tipo inválido.`);
  const kind = KINDS.includes(b.binding?.kind) ? b.binding.kind : 'none';
  return {
    id: `b${i + 1}`, type: b.type, text: str(b.text), number: str(b.number, 20), answer_type: str(b.answer_type || 'nenhum', 30),
    audience: ['responsavel', 'terapeuta', 'identificacao'].includes(b.audience) ? b.audience : 'responsavel',
    binding: { kind, field: str(b.binding?.field, 300), fields: (b.binding?.fields || []).map((f) => ({ name: str(f.name, 300), role: str(f.role, 20), ...(f.chars ? { chars: Number(f.chars) } : {}) })) },
    options: (b.options || []).map((o) => ({ value: str(o.value, 300), label: str(o.label, 500) })),
    prefill: str(b.prefill, 40), page: Number.isInteger(b.page) ? b.page : 0, required: !!b.required, verified: true, verifyNote: '', ocr: false,
    ...(b.hint ? { hint: str(b.hint, 500) } : {}),
  };
}

async function inventoryOf(type, buffer) {
  if (type === 'pdf') {
    const info = await inspectPdfForm(buffer);
    return { pageCount: info.pageCount, filled: info.filledCount, inventory: info.fields.map((f) => ({ name: f.name, kind: f.kind, options: f.options || [], maxLength: f.maxLength || null, multiline: !!f.multiline, pages: [...new Set(f.widgets.map((w) => w.page))] })) };
  }
  const info = await inspectDocxForm(buffer);
  return { pageCount: 1, filled: info.filledCount, headers: info.headers, lines: info.lines, inventory: info.controls.map((c) => ({ name: c.key, kind: c.type === 'checkbox' ? 'checkbox' : c.type === 'dropdown' ? 'dropdown' : 'text', label: c.alias || c.tag || '', options: c.options || [], date: c.type === 'date' })) };
}

// Lê e valida o pacote inteiro antes de gravar qualquer coisa.
export async function readPack(zipBuffer) {
  let zip;
  try { zip = await JSZip.loadAsync(zipBuffer); } catch { throw bad('O arquivo enviado não é um pacote .zip válido.'); }
  const mf = zip.file('manifest.json');
  if (!mf) throw bad('Pacote sem manifest.json: envie o pacote de documentos oficiais fornecido.');
  let manifest;
  try { manifest = JSON.parse(await mf.async('string')); } catch { throw bad('manifest.json inválido.'); }
  if (manifest.format !== PACK_FORMAT || !Array.isArray(manifest.documents) || !manifest.documents.length) throw bad('Este não é um pacote de documentos oficiais.');
  const docs = [];
  for (const d of manifest.documents) {
    const key = str(d.key, 40);
    if (!/^[a-z0-9_]+$/.test(key)) throw bad('Documento do pacote sem identificação válida.');
    const f = zip.file(str(d.file, 200));
    if (!f) throw bad(`Arquivo do documento "${d.name}" não está no pacote.`);
    let buffer = await f.async('nodebuffer');
    if (sha256(buffer) !== d.sha256) throw bad(`O arquivo de "${d.name}" foi alterado depois de conferido (código de integridade diferente).`);
    const type = d.source_type === 'docx' ? 'docx' : 'pdf';
    // O modelo é sempre gravado em branco, mesmo que o arquivo tenha vindo com algo preenchido.
    buffer = type === 'pdf' ? await blankPdfForm(buffer) : await blankDocxForm(buffer);
    const inv = await inventoryOf(type, buffer);
    const blocks = (d.blocks || []).map(cleanBlock);
    const data = { blocks, inventory: inv.inventory, ignoredFields: (d.ignoredFields || []).map((x) => str(x, 300)) };
    const audit = auditExtraction(data);
    if (audit.errors) throw bad(`"${d.name}": ${audit.errors} problema(s) na ligação com os campos do arquivo — ${audit.issues.filter((i) => i.level === 'erro').slice(0, 3).map((i) => i.text).join(' | ')}`);
    // Texto literal: onde o arquivo tem camada de texto, cada pergunta/instrução tem de existir exatamente nele.
    if (d.textSource !== 'transcricao') {
      const full = type === 'pdf'
        ? squash((await pdfPagesText(buffer, { ocr: false })).flatMap((p) => p.lines.map((l) => l.text)).join(' '))
        : squash((inv.lines || []).map((l) => l.replace(/⟦c:[^⟧]+⟧/g, ' ').replace(/ \| /g, ' ')).join(' ') + ' ' + (inv.headers || []).join(' '));
      const miss = blocks.filter((b) => b.text && !literalIn(full, squash(b.text)));
      if (miss.length) throw bad(`"${d.name}": ${miss.length} texto(s) não conferem literalmente com o documento (ex.: "${miss[0].text.slice(0, 80)}").`);
    }
    docs.push({
      key, name: str(d.name, 200), description: str(d.description, 2000), recipient: d.recipient === 'escola' ? 'escola' : 'familia', order: Number(d.order) || docs.length + 1,
      type, filename: str(d.filename || d.file, 200), buffer, sha256: d.sha256, textSource: d.textSource === 'transcricao' ? 'transcricao' : 'texto_do_arquivo',
      pageCount: inv.pageCount, inventory: inv.inventory, headers: inv.headers, blocks, ignoredFields: data.ignoredFields, audit,
      fingerprint: sha256(Buffer.from(JSON.stringify([d.sha256, blocks, data.ignoredFields]))),
    });
  }
  return { manifest: { version: str(manifest.version, 40), createdAt: str(manifest.createdAt, 40) }, docs };
}

// O texto precisa estar no documento exatamente assim; quando a frase quebra de linha e o leitor intercala
// outra coluna (ex.: números da escala), aceita até 4 trechos contíguos, na ordem, cada um literal.
export function literalIn(full, t) {
  if (full.includes(t)) return true;
  let pos = 0, rest = t;
  for (let pieces = 0; pieces < 4 && rest; pieces++) {
    let len = rest.length, at = -1;
    const min = Math.min(6, rest.length);
    while (len >= min && (at = full.indexOf(rest.slice(0, len), pos)) < 0) len--;
    if (at < 0 || (pieces && at - pos > 400)) return false;
    pos = at + len;
    rest = rest.slice(len);
  }
  return !rest;
}

export async function officialTemplates(userId) {
  const rows = (await q('SELECT * FROM form_templates WHERE owner_id=$1', [userId])).rows;
  return rows.map((t) => ({ ...t, d: open(t.data) })).filter((t) => t.d.official);
}

export async function installPack(userId, zipBuffer) {
  const pack = await readPack(zipBuffer);
  const existing = await officialTemplates(userId);
  const result = [];
  for (const d of pack.docs) {
    const t = existing.find((x) => x.d.officialKey === d.key);
    if (t) {
      const cur = await one(`SELECT id, data FROM form_versions WHERE template_id=$1 AND status='aprovado' ORDER BY version DESC LIMIT 1`, [t.id]);
      if (cur && open(cur.data).fingerprint === d.fingerprint) { result.push({ key: d.key, name: d.name, action: 'sem_alteracao', template_id: t.id, version_id: cur.id }); continue; }
    }
    const file = await saveFile(userId, { filename: d.filename, mime: d.type === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: d.buffer });
    const now = new Date().toISOString();
    const vdata = {
      name: d.name, filename: d.filename, sha256: d.sha256, size: d.buffer.length, uploadedAt: now, official: true, officialKey: d.key, fingerprint: d.fingerprint, textSource: d.textSource,
      pageCount: d.pageCount, inventory: d.inventory, headers: d.headers, originalHadAnswers: false, ignoredFields: d.ignoredFields, blocks: d.blocks,
      pages: Array.from({ length: d.pageCount }, (_, i) => ({ index: i, ocr: false, unreadable: [], notes: '', confirmed: true, confirmedAt: now, text: '' })),
      audit: d.audit, approval: { at: now, official: true, note: 'Documento oficial instalado a partir do pacote conferido.' },
    };
    const out = await tx(async (c) => {
      let tid = t?.id;
      const tdata = { name: d.name, description: d.description, official: true, officialKey: d.key, recipient: d.recipient, order: d.order };
      if (!tid) {
        let code = `OF-${String(d.order).padStart(2, '0')}`;
        if ((await c.query('SELECT 1 FROM form_templates WHERE owner_id=$1 AND code=$2', [userId, code])).rows.length) code = `OF-${d.key.toUpperCase().slice(0, 12)}`;
        tid = (await c.query('INSERT INTO form_templates(owner_id, code, data) VALUES ($1,$2,$3) RETURNING id', [userId, code, seal(tdata)])).rows[0].id;
      } else {
        await c.query(`UPDATE form_templates SET data=$3, status='ativo', updated_at=now() WHERE id=$1 AND owner_id=$2`, [tid, userId, seal({ ...t.d, ...tdata })]);
        await c.query(`UPDATE form_versions SET status='substituido', updated_at=now() WHERE template_id=$1 AND status='aprovado'`, [tid]);
      }
      const v = (await c.query(`INSERT INTO form_versions(owner_id, template_id, version, status, source_type, original_file_id, blank_file_id, data, approved_at, approved_by)
        VALUES ($1,$2,(SELECT COALESCE(max(version),0)+1 FROM form_versions WHERE template_id=$2),'aprovado',$3,$4,$4,$5, now(), $1) RETURNING id, version`, [userId, tid, d.type, file.id, seal(vdata)])).rows[0];
      return { template_id: tid, version_id: v.id, version: v.version };
    });
    result.push({ key: d.key, name: d.name, action: t ? 'atualizado' : 'instalado', ...out });
  }
  return { documents: result };
}

export async function isOfficialTemplate(userId, templateId) {
  const t = await one('SELECT data FROM form_templates WHERE id=$1 AND owner_id=$2', [templateId, userId]);
  return !!(t && open(t.data).official);
}

export async function versionIsOfficial(userId, versionId) {
  const v = await loadVersion(userId, versionId);
  return !!v?.template?.official;
}
