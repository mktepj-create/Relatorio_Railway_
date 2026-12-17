// Biblioteca de Avaliações e Documentos: processamento, verificação literal, auditoria da extração e versões.
import { q, one } from '../../db/pool.js';
import { seal, open } from '../../lib/crypto.js';
import { log, AppError } from '../../lib/http.js';
import { getFile, saveFile } from '../repo.js';
import { getSettings } from '../settings.js';
import { aiInfo } from '../../ai/provider.js';
import * as ai from '../../ai/tasks.js';
import { inspectPdfForm, blankPdfForm } from './pdfForm.js';
import { inspectDocxForm, blankDocxForm } from './docxForm.js';
import { pdfPagesText } from './pageText.js';
import { pdfPagesAsPng } from '../ocr.js';
import { docxToPdf } from '../pdf.js';

export const VERSION_STATUS = { processando: 'Processando', conferencia: 'Aguardando conferência', aprovado: 'Aprovado', erro: 'Erro no processamento', substituido: 'Substituído por versão mais nova' };

// ------------------------------------------------------------------ util
// Comparação literal: só espaços/quebras de linha são ignorados. Uma vírgula diferente já reprova.
export const squash = (s) => String(s || '').normalize('NFC').replace(/\s+/g, '');
const norm1000 = (v, max) => Math.round((v / max) * 1000);

export function mapVersion(row) {
  if (!row) return null;
  const { data, ...rest } = row;
  return { ...rest, ...open(data) };
}

export async function loadVersion(userId, id, client = null) {
  const exec = client ? client.query.bind(client) : q;
  const row = (await exec('SELECT v.*, t.code, t.status template_status, t.data tdata FROM form_versions v JOIN form_templates t ON t.id=v.template_id WHERE v.id=$1 AND v.owner_id=$2', [id, userId])).rows[0];
  if (!row) return null;
  const { tdata, ...rest } = row;
  return { ...mapVersion(rest), template: open(tdata) };
}

export async function saveVersionData(userId, id, data, status = null) {
  await q(`UPDATE form_versions SET data=$3, status=COALESCE($4,status), updated_at=now() WHERE id=$1 AND owner_id=$2`, [id, userId, seal(data), status]);
}

export function stripVersion(v) {
  const { id, owner_id, template_id, version, status, source_type, original_file_id, blank_file_id, approved_at, approved_by, created_at, updated_at, code, template_status, template, ...data } = v;
  return data;
}

export async function nextCode(userId) {
  const r = await one(`SELECT count(*)::int n FROM form_templates WHERE owner_id=$1`, [userId]);
  for (let n = r.n + 1; ; n++) {
    const code = `AV-${String(n).padStart(4, '0')}`;
    if (!(await one('SELECT 1 FROM form_templates WHERE owner_id=$1 AND code=$2', [userId, code]))) return code;
  }
}

// ------------------------------------------------------------------ fila
const queue = [];
let active = 0;
export function enqueueVersion(userId, id) { queue.push([userId, id]); pump(); }
function pump() {
  while (active < 1 && queue.length) {
    const [u, i] = queue.shift();
    active++;
    processVersion(u, i).catch((e) => log('error', 'form processing failed', { id: i, error: e.message })).finally(() => { active--; pump(); });
  }
}
export async function recoverStaleVersions() {
  const rows = (await q(`SELECT id, owner_id FROM form_versions WHERE status='processando' AND updated_at < now() - interval '30 minutes'`)).rows;
  for (const r of rows) {
    const v = await loadVersion(r.owner_id, r.id);
    await saveVersionData(r.owner_id, r.id, { ...stripVersion(v), processing: { ...(v.processing || {}), error: 'O processamento foi interrompido (reinício do servidor). Clique em "Processar novamente".' } }, 'erro');
  }
}

async function learnedHints(userId) {
  const rows = (await q(`SELECT data FROM form_learning WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 25`, [userId])).rows.map((r) => open(r.data));
  return rows.map((r) => `- ${r.rule || `${r.field}: "${r.before}" → "${r.after}"`}`).join('\n');
}

// ------------------------------------------------------------------ processamento
export async function processVersion(userId, id) {
  const v = await loadVersion(userId, id);
  if (!v || v.status !== 'processando') return;
  const data = stripVersion(v);
  data.processing = { startedAt: new Date().toISOString(), step: 'lendo o documento' };
  try {
    const settings = await getSettings(userId);
    if (!settings.ai.enabled || !aiInfo().configured) throw new AppError(400, 'A IA está desativada ou não configurada; ela é necessária para estruturar o documento.');
    const file = await getFile(userId, v.original_file_id);
    const learned = await learnedHints(userId);
    let result;
    if (v.source_type === 'pdf') result = await processPdf(userId, file.buffer, data, learned);
    else result = await processDocx(userId, file.buffer, data, learned);
    const blank = await saveFile(userId, { filename: `${data.name} (em branco).${v.source_type}`, mime: file.mime, buffer: result.blank });
    await q('UPDATE form_versions SET blank_file_id=$3 WHERE id=$1 AND owner_id=$2', [id, userId, blank.id]);
    Object.assign(data, result.data);
    data.audit = auditExtraction(data);
    data.processing = { ...data.processing, step: null, finishedAt: new Date().toISOString(), error: null };
    await saveVersionData(userId, id, data, 'conferencia');
  } catch (e) {
    log('error', 'form version', { id, error: e.message });
    data.processing = { ...data.processing, error: e.message || 'Falha no processamento.', finishedAt: new Date().toISOString() };
    await saveVersionData(userId, id, data, 'erro');
  }
}

function widgetLine(f, w, page) {
  const opts = f.kind === 'radio' || f.kind === 'dropdown' || f.kind === 'list' ? ` | opções: ${(f.options || []).join(' / ')}` : '';
  const ws = f.widgets.filter((x) => x.page === page.index);
  const pos = ws.map((x) => `${norm1000(x.x, page.w)},${norm1000(page.h - (x.y + x.h), page.h)}${x.states?.length ? `(${x.states.join('/')})` : ''}`).join(' ');
  return `${f.name} | ${f.kind}${opts}${f.maxLength ? ` | máx. ${f.maxLength} caracteres` : ''} | ${pos}`;
}

async function processPdf(userId, buffer, data, learned) {
  const info = await inspectPdfForm(buffer);
  if (!info.fields.length) throw new AppError(400, 'Este PDF não tem campos preenchíveis. Envie a versão preenchível do documento (com campos de formulário) para que as respostas possam ser inseridas no próprio original.');
  const blank = await blankPdfForm(buffer);
  const pages = await pdfPagesText(blank);
  const images = await pdfPagesAsPng(blank, { dpi: 110, maxPages: pages.length });
  data.pageCount = info.pageCount;
  data.inventory = info.fields.map((f) => ({ name: f.name, kind: f.kind, options: f.options || [], maxLength: f.maxLength || null, multiline: !!f.multiline, pages: [...new Set(f.widgets.map((w) => w.page))] }));
  data.originalHadAnswers = info.filledCount > 0;
  data.pages = [];
  const blocks = [];
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    data.processing.step = `estruturando a página ${i + 1} de ${pages.length}`;
    const pageInfo = { index: i, w: p.w, h: p.h };
    const fieldsHere = info.fields.filter((f) => f.widgets.some((w) => w.page === i));
    // Para cada campo, só a página do primeiro widget é responsável por ele (evita duplicar entre páginas).
    const owned = fieldsHere.filter((f) => Math.min(...f.widgets.map((w) => w.page)) === i);
    const linesText = p.lines.map((l) => `${l.id} | ${norm1000(l.x0, p.w)},${norm1000(p.h - l.y1, p.h)} | ${l.text}`).join('\n');
    const widgetsText = owned.map((f) => widgetLine(f, null, pageInfo)).join('\n');
    const out = await ai.structureFormPage({ userId, docName: data.name, pageNo: i + 1, pageCount: pages.length, image: images[i], linesText, widgetsText, learned });
    const pageText = squash(p.lines.map((l) => l.text).join(' '));
    for (const b of out.blocks || []) blocks.push(verifyBlock({ ...b, page: i }, pageText, !!p.ocr));
    data.pages.push({ index: i, ocr: !!p.ocr, ocrConfidence: p.ocrConfidence ?? null, unreadable: out.unreadable || [], notes: out.notes || '', confirmed: false, text: p.lines.map((l) => l.text).join('\n') });
  }
  data.blocks = finalizeBlocks(blocks);
  return { blank, data };
}

async function processDocx(userId, buffer, data, learned) {
  const info = await inspectDocxForm(buffer);
  if (!info.controls.length) throw new AppError(400, 'Este documento Word não tem campos preenchíveis (controles de conteúdo). Envie a versão preenchível para que as respostas possam ser inseridas no próprio original.');
  const blank = await blankDocxForm(buffer);
  data.inventory = info.controls.map((c) => ({ name: c.key, kind: c.type === 'checkbox' ? 'checkbox' : c.type === 'dropdown' ? 'dropdown' : 'text', label: c.alias || c.tag || '', options: c.options || [], date: c.type === 'date' }));
  data.originalHadAnswers = info.filledCount > 0;
  const byKey = new Map(info.controls.map((c) => [c.key, c]));
  // Partes de até ~45 linhas, cortando em linhas sem controles quando possível.
  const parts = [];
  let cur = [];
  for (const l of info.lines) {
    cur.push(l);
    if (cur.length >= 45 && !/⟦c:/.test(l)) { parts.push(cur); cur = []; } else if (cur.length >= 60) { parts.push(cur); cur = []; }
  }
  if (cur.length) parts.push(cur);
  // " | " separa as células da tabela na leitura; não faz parte do texto original.
  const fullText = squash(info.lines.map((l) => l.replace(/⟦c:[^⟧]+⟧/g, ' ').replace(/ \| /g, ' ')).join(' ') + ' ' + (info.headers || []).join(' '));
  data.pages = [];
  const blocks = [];
  for (let i = 0; i < parts.length; i++) {
    data.processing.step = `estruturando a parte ${i + 1} de ${parts.length}`;
    const keys = [...new Set(parts[i].flatMap((l) => [...l.matchAll(/⟦c:([^⟧]+)⟧/g)].map((m) => m[1])))];
    const widgetsText = keys.map((k) => { const c = byKey.get(k); return `${k} | ${c.type}${c.options ? ` | opções: ${c.options.join(' / ')}` : ''} | ${c.alias || c.tag || ''}`; }).join('\n');
    const out = await ai.structureFormPage({ userId, docName: data.name, pageNo: i + 1, pageCount: parts.length, linesText: parts[i].join('\n'), widgetsText, learned, docx: true });
    for (const b of out.blocks || []) blocks.push(verifyBlock({ ...b, page: i }, fullText, false));
    data.pages.push({ index: i, ocr: false, unreadable: out.unreadable || [], notes: out.notes || '', confirmed: false, text: parts[i].map((l) => l.replace(/⟦c:[^⟧]+⟧/g, '[campo]')).join('\n') });
  }
  data.pageCount = parts.length;
  data.headers = info.headers;
  data.blocks = finalizeBlocks(blocks);
  return { blank, data };
}

// Verificação literal local: o texto devolvido pela IA precisa existir exatamente no documento.
export function verifyBlock(b, pageText, ocr) {
  const text = String(b.text || '');
  const t = squash(text.replace(/\[ilegível\]/gi, ''));
  let verified = false;
  let note = '';
  if (/\[ilegível\]/i.test(text)) note = 'Trecho ilegível — confira com o original e transcreva manualmente.';
  else if (!t) verified = b.type !== 'pergunta' || !!b.number;
  else if (ocr) note = 'Página digitalizada: o texto foi lido por OCR e precisa ser conferido palavra por palavra com a imagem do original.';
  else if (pageText.includes(t)) verified = true;
  else note = 'O texto não foi encontrado exatamente assim no documento original. Confira e corrija.';
  const options = (b.options || []).map((o) => ({ value: String(o.value ?? ''), label: String(o.label ?? '') }));
  return {
    type: b.type, text, number: String(b.number || ''), answer_type: b.answer_type || 'nenhum', audience: b.audience || 'responsavel',
    binding: { kind: b.binding?.kind || 'none', field: b.binding?.field || '', fields: (b.binding?.fields || []).map((f) => ({ name: f.name, role: f.role || '' })) },
    options, prefill: b.prefill || '', page: b.page, required: false, verified, verifyNote: note, ocr,
  };
}

function finalizeBlocks(blocks) {
  return blocks.map((b, i) => ({ id: `b${i + 1}`, ...b }));
}

// Campos que cada bloco ocupa no documento.
export function blockFields(b) {
  const k = b.binding?.kind;
  if (k === 'radio' || k === 'text' || k === 'checkbox') return b.binding.field ? [b.binding.field] : [];
  if (k === 'checkboxes') return b.options.map((o) => o.value).filter(Boolean);
  if (k === 'date_parts' || k === 'text_lines') return (b.binding.fields || []).map((f) => f.name).filter(Boolean);
  return [];
}

// ------------------------------------------------------------------ auditoria da extração
export function auditExtraction(data) {
  const inv = new Map((data.inventory || []).map((f) => [f.name, f]));
  const used = new Map();
  const issues = [];
  for (const b of data.blocks || []) {
    for (const f of blockFields(b)) {
      if (!inv.has(f)) issues.push({ level: 'erro', block: b.id, text: `O item "${short(b.text)}" aponta para um campo que não existe no documento (${f}).` });
      used.set(f, [...(used.get(f) || []), b.id]);
    }
    if (b.binding?.kind === 'radio' && inv.has(b.binding.field)) {
      const opts = inv.get(b.binding.field).options || [];
      for (const o of b.options) if (!opts.includes(o.value)) issues.push({ level: 'erro', block: b.id, text: `A alternativa "${o.label || o.value}" do item "${short(b.text)}" não corresponde a nenhuma opção do campo no documento.` });
      const missing = opts.filter((o) => !b.options.some((x) => x.value === o));
      if (missing.length) issues.push({ level: 'erro', block: b.id, text: `O item "${short(b.text)}" está sem as alternativas ${missing.join(', ')} que existem no documento.` });
    }
    if (b.type === 'pergunta' && b.audience !== 'terapeuta' && b.binding?.kind === 'none' && b.answer_type !== 'nenhum') issues.push({ level: 'alerta', block: b.id, text: `A pergunta "${short(b.text)}" não tem campo no documento: a resposta ficará registrada no sistema, mas não será inserida no original.` });
    if (['escolha_unica', 'escala', 'sim_nao', 'multipla_escolha'].includes(b.answer_type) && b.type === 'pergunta' && !b.options.length && !(b.answer_type === 'sim_nao' && ['checkbox', 'none', 'text'].includes(b.binding?.kind))) issues.push({ level: 'erro', block: b.id, text: `A pergunta "${short(b.text)}" é de escolha, mas está sem alternativas.` });
    if (!b.verified && b.verifyNote) issues.push({ level: b.ocr ? 'conferir' : 'erro', block: b.id, text: b.verifyNote });
  }
  for (const [f, ids] of used) if (ids.length > 1) issues.push({ level: 'erro', block: ids[1], text: `O campo ${f} foi ligado a mais de um item (${ids.join(', ')}).` });
  const ignored = new Set(data.ignoredFields || []);
  const unmapped = [...inv.keys()].filter((f) => !used.has(f) && !ignored.has(f));
  for (const f of unmapped) issues.push({ level: 'erro', field: f, text: `O campo "${f}" do documento não foi ligado a nenhum item. Ligue-o a um item ou marque como "não usado".` });
  const qs = (data.blocks || []).filter((b) => b.type === 'pergunta');
  const unreadable = (data.pages || []).flatMap((p) => p.unreadable || []);
  for (const u of unreadable) issues.push({ level: 'conferir', text: `Trecho marcado como ilegível: ${u}` });
  return {
    checkedAt: new Date().toISOString(),
    fieldsTotal: inv.size,
    fieldsMapped: used.size,
    fieldsIgnored: ignored.size,
    unmapped,
    questions: qs.length,
    forGuardians: qs.filter((b) => b.audience !== 'terapeuta').length,
    therapistOnly: (data.blocks || []).filter((b) => b.audience === 'terapeuta').length,
    instructions: (data.blocks || []).filter((b) => ['instrucao', 'observacao'].includes(b.type)).length,
    sections: (data.blocks || []).filter((b) => ['secao', 'subtitulo'].includes(b.type)).length,
    verified: (data.blocks || []).filter((b) => b.verified).length,
    toConfer: (data.blocks || []).filter((b) => !b.verified).length,
    errors: issues.filter((i) => i.level === 'erro').length,
    issues,
  };
}
const short = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > 70 ? `${t.slice(0, 67)}…` : t; };

// Pode aprovar? Todas as páginas conferidas e nenhum erro bloqueante.
export function approvalBlockers(v) {
  const out = [];
  if (v.status !== 'conferencia') out.push('A versão não está em conferência.');
  const pend = (v.pages || []).filter((p) => !p.confirmed).length;
  if (pend) out.push(`${pend} ${pend === 1 ? 'página/parte ainda não foi conferida' : 'páginas/partes ainda não foram conferidas'}.`);
  const a = auditExtraction(v);
  if (a.errors) out.push(`${a.errors} ${a.errors === 1 ? 'problema de extração precisa' : 'problemas de extração precisam'} ser resolvidos.`);
  if (!a.forGuardians) out.push('Nenhuma pergunta para os responsáveis foi identificada.');
  return out;
}

// Imagens das páginas para a conferência (o original como está).
const imgCache = new Map();
export async function versionPageImages(userId, v) {
  const key = `${v.id}:${v.blank_file_id}`;
  if (imgCache.has(key)) return imgCache.get(key);
  const file = await getFile(userId, v.blank_file_id || v.original_file_id);
  const pdf = v.source_type === 'pdf' ? file.buffer : await docxToPdf(file.buffer);
  const imgs = await pdfPagesAsPng(pdf, { dpi: 100, maxPages: 40 });
  imgCache.set(key, imgs);
  if (imgCache.size > 12) imgCache.delete(imgCache.keys().next().value);
  return imgs;
}

export function summarizeVersion(v) {
  const a = v.audit || {};
  return {
    id: v.id, template_id: v.template_id, version: v.version, status: v.status, statusLabel: VERSION_STATUS[v.status], source_type: v.source_type,
    approved_at: v.approved_at, created_at: v.created_at, updated_at: v.updated_at, pageCount: v.pageCount || 0,
    questions: a.questions || 0, forGuardians: a.forGuardians || 0, fieldsTotal: a.fieldsTotal || 0, fieldsMapped: a.fieldsMapped || 0,
    errors: a.errors || 0, toConfer: a.toConfer || 0, pagesConfirmed: (v.pages || []).filter((p) => p.confirmed).length,
    processing: v.processing ? { step: v.processing.step, error: v.processing.error } : null,
  };
}
