// Preenchimento dos documentos ORIGINAIS com as respostas e auditoria obrigatória sobre o arquivo exportado.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { q, one } from '../../db/pool.js';
import { seal, open } from '../../lib/crypto.js';
import { AppError, log } from '../../lib/http.js';
import { config } from '../../config.js';
import { getFile, saveFile, getPatient, patientName } from '../repo.js';
import { getSettings } from '../settings.js';
import { aiInfo } from '../../ai/provider.js';
import { makePseudo } from '../../ai/pseudonymize.js';
import * as ai from '../../ai/tasks.js';
import { ageAt } from '../../../shared/schema.js';
import { fillPdfForm, readPdfForm, inspectPdfForm, textOverflow, pageContentHashes } from './pdfForm.js';
import { fillDocxForm, readDocxForm, docxStaticText } from './docxForm.js';
import { loadVersion, blockFields } from './library.js';
import { docxToPdf, queued, runCmd } from '../pdf.js';

export const AUDIT_LABEL = { aprovado: 'APROVADO', pendente_revisao: 'PENDENTE DE REVISÃO', erro_documento: 'ERRO DE DOCUMENTO' };

const fmtDate = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || '') ? iso.split('-').reverse().join('/') : String(iso || ''));
const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length) || v === false;

// ------------------------------------------------------------------ respostas
export function mapResponse(row) {
  if (!row) return null;
  const { answers, data, ...rest } = row;
  return { ...rest, answers: answers ? open(answers) : {}, ...open(data) };
}

// O que vai para o documento: alteração da terapeuta (se houver) sobre a resposta dos responsáveis.
export function effectiveAnswers(resp) {
  const out = { ...(resp.answers || {}) };
  for (const [k, e] of Object.entries(resp.edits || {})) out[k] = e.value;
  return out;
}

const todayBR = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

// Nome e profissão da terapeuta para os campos de examinador (cadastro do perfil; na falta, o nome da conta).
export async function therapistProfile(userId) {
  const prof = (await getSettings(userId)).profile || {};
  const u = await one('SELECT name FROM users WHERE id=$1', [userId]);
  return { ...prof, name: prof.name || u?.name || '', profession: prof.profession || 'Terapeuta Ocupacional' };
}

// Dados já conhecidos que entram nos campos de identificação (a família só confere).
export function prefillFor(patient, request, therapist = {}) {
  const g = (patient.guardians || [])[0] || {};
  const parts = String(patient.name || '').trim().split(/\s+/).filter(Boolean);
  return {
    nome_crianca: patient.name || '',
    primeiro_nome: parts[0] || '',
    nome_do_meio: parts.length > 2 ? parts.slice(1, -1).join(' ') : '',
    sobrenome: parts.length > 1 ? parts[parts.length - 1] : '',
    data_nascimento: patient.birthDate || '',
    idade: patient.birthDate ? (ageAt(patient.birthDate)?.text || '') : '',
    sexo: patient.sex || '',
    escola: patient.school || '',
    nome_responsavel: request?.respondent?.name || (request?.recipient === 'escola' ? '' : g.name) || '',
    parentesco: request?.respondent?.relation || (request?.recipient === 'escola' ? '' : g.relation) || '',
    data_preenchimento: todayBR(),
    nome_terapeuta: therapist.name || '',
    profissao_terapeuta: therapist.profession || '',
  };
}

// Valor do pré-preenchimento no formato da pergunta (alternativas: casa pelo rótulo, sem acento/maiúscula).
export function prefillAnswer(b, raw) {
  if (raw == null || raw === '') return null;
  if (b.options?.length) {
    const o = b.options.find((x) => fold(x.label) === fold(raw) || fold(x.value) === fold(raw));
    return o ? o.value : null;
  }
  return raw;
}

// Divide um texto em linhas que cabem em cada campo (o que sobrar fica no último e a auditoria aponta).
export function splitLines(text, fields) {
  const words = String(text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const out = fields.map(() => '');
  let i = 0;
  for (const w of words) {
    const cap = fields[i]?.chars || 90;
    if (out[i] && (out[i].length + 1 + w.length) > cap && i < fields.length - 1) i++;
    out[i] = out[i] ? `${out[i]} ${w}` : w;
  }
  return out;
}

export const answerable = (b) => b.type === 'pergunta' && b.audience !== 'terapeuta' && b.answer_type !== 'nenhum';

// Valor de cada campo do documento a partir das respostas. Nada é adivinhado: se não há como posicionar, fica registrado.
export function fieldValuesFor(version, answers, prefill = null) {
  const values = {};
  const unplaced = [];
  for (const b of version.blocks || []) {
    // Campos da profissional que o cadastro já sabe (ex.: nome do examinador) também vão para o documento.
    const therapistPrefill = prefill && b.type === 'pergunta' && b.audience === 'terapeuta' && b.prefill && prefill[b.prefill];
    if (!answerable(b) && !therapistPrefill) continue;
    const v = therapistPrefill ? prefillAnswer(b, prefill[b.prefill]) : answers[b.id];
    const k = b.binding?.kind;
    if (k === 'none' || !k) { if (!isEmpty(v)) unplaced.push({ block: b.id, reason: 'pergunta sem campo no documento original' }); continue; }
    if (k === 'radio') values[b.binding.field] = v == null ? '' : String(v);
    else if (k === 'checkbox') values[b.binding.field] = v === true || v === 'true' || v === 'sim';
    else if (k === 'checkboxes') {
      const chosen = new Set(Array.isArray(v) ? v.map(String) : v == null || v === '' ? [] : [String(v)]);
      for (const o of b.options) values[o.value] = chosen.has(o.value);
    } else if (k === 'text') {
      values[b.binding.field] = b.answer_type === 'data' ? fmtDate(v) : Array.isArray(v) ? v.join(', ') : String(v ?? '');
    } else if (k === 'text_lines') {
      const lines = splitLines(Array.isArray(v) ? v.join(', ') : v, b.binding.fields || []);
      (b.binding.fields || []).forEach((f, i) => { values[f.name] = lines[i] || ''; });
    } else if (k === 'date_parts') {
      const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
      for (const f of b.binding.fields || []) {
        const role = (f.role || '').toLowerCase();
        values[f.name] = !m ? '' : role.startsWith('d') ? m[3] : role.startsWith('m') ? m[2] : role.startsWith('a') ? (/aa$|2/.test(role) && !/aaaa/.test(role) ? m[1].slice(2) : m[1]) : '';
      }
    }
  }
  return { values, unplaced };
}

// Resposta "lida de volta" do arquivo para cada pergunta (mesma regra no sentido inverso).
export function answerFromFile(b, fileValues) {
  const k = b.binding?.kind;
  if (k === 'radio') return fileValues[b.binding.field] ?? null;
  if (k === 'checkbox') return !!fileValues[b.binding.field];
  if (k === 'checkboxes') return b.options.filter((o) => fileValues[o.value] === true).map((o) => o.value);
  if (k === 'text') return fileValues[b.binding.field] ?? null;
  if (k === 'date_parts') return (b.binding.fields || []).map((f) => fileValues[f.name] || '').join('/');
  if (k === 'text_lines') return (b.binding.fields || []).map((f) => fileValues[f.name] || '').filter(Boolean).join(' ');
  return undefined;
}

export function displayAnswer(b, v) {
  if (isEmpty(v) && v !== false) return '';
  if (b.answer_type === 'data') return fmtDate(v);
  if (Array.isArray(v)) return v.map((x) => b.options.find((o) => o.value === x)?.label || x).join('; ');
  if (b.options?.length) { const o = b.options.find((x) => x.value === String(v)); if (o) return o.label && o.label !== o.value ? (o.value.length <= 3 ? `${o.label} (${o.value})` : o.label) : o.value; }
  if (typeof v === 'boolean') return v ? 'Sim' : 'Não';
  return String(v);
}

// ------------------------------------------------------------------ inspeção visual
async function renderGray(pdfBuffer, dpi = 40) {
  return queued(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-aud-'));
    try {
      const input = path.join(dir, 'in.pdf');
      await fs.writeFile(input, pdfBuffer);
      await runCmd(config.pdftoppmPath, ['-png', '-gray', '-r', String(dpi), input, path.join(dir, 'p')], 180000);
      const files = (await fs.readdir(dir)).filter((f) => f.startsWith('p') && f.endsWith('.png')).sort((a, b) => Number(a.match(/(\d+)\.png$/)[1]) - Number(b.match(/(\d+)\.png$/)[1]));
      return await Promise.all(files.map(async (f) => { const { data, info } = await sharp(path.join(dir, f)).greyscale().raw().toBuffer({ resolveWithObject: true }); return { data, w: info.width, h: info.height }; }));
    } finally { fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
  });
}

// Compara o original em branco com o exportado: fora dos campos nada pode mudar; dentro de cada campo preenchido algo precisa aparecer.
async function visualCheck(blank, filled, inspect, values) {
  const dpi = 40;
  const k = dpi / 72;
  const [A, B] = await Promise.all([renderGray(blank, dpi), renderGray(filled, dpi)]);
  const res = { pagesCompared: Math.min(A.length, B.length), outsideChangedPx: 0, invisible: [], ok: true };
  if (A.length !== B.length) { res.ok = false; res.pageMismatch = true; return res; }
  const masks = A.map((p) => new Uint8Array(p.w * p.h));
  const rects = [];
  for (const f of inspect.fields) {
    for (const w of f.widgets) {
      const p = A[w.page];
      if (!p) continue;
      const pageH = inspect.pageSizes[w.page].h;
      const x0 = Math.max(0, Math.floor(w.x * k) - 2), x1 = Math.min(p.w, Math.ceil((w.x + w.w) * k) + 2);
      const y0 = Math.max(0, Math.floor((pageH - w.y - w.h) * k) - 2), y1 = Math.min(p.h, Math.ceil((pageH - w.y) * k) + 2);
      for (let y = y0; y < y1; y++) masks[w.page].fill(1, y * p.w + x0, y * p.w + x1);
      // Grupos de opção: o estado do widget pode ser o próprio valor ou o índice da opção (/Opt).
      const wi = f.widgets.indexOf(w);
      rects.push({ field: f.name, kind: f.kind, states: [...(w.states || []), ...(f.kind === 'radio' && f.options?.[wi] != null ? [String(f.options[wi])] : [])], page: w.page, x0, x1, y0, y1 });
    }
  }
  for (let i = 0; i < A.length; i++) {
    const a = A[i].data, b = B[i].data, m = masks[i];
    if (A[i].w !== B[i].w || A[i].h !== B[i].h) { res.ok = false; res.pageMismatch = true; continue; }
    for (let j = 0; j < a.length; j++) if (!m[j] && Math.abs(a[j] - b[j]) > 60) res.outsideChangedPx++;
  }
  // Cada campo preenchido precisa ter marca visível no lugar certo.
  for (const [name, v] of Object.entries(values)) {
    if (isEmpty(v)) continue;
    const rs = rects.filter((r) => r.field === name && (r.kind !== 'radio' || r.states.includes(String(v))));
    if (!rs.length) { res.invisible.push(name); continue; }
    const seen = rs.some((r) => {
      const a = A[r.page].data, b = B[r.page].data, W = A[r.page].w;
      let diff = 0;
      for (let y = r.y0; y < r.y1; y++) for (let x = r.x0; x < r.x1; x++) if (Math.abs(a[y * W + x] - b[y * W + x]) > 40) diff++;
      return diff >= 2;
    });
    if (!seen) res.invisible.push(name);
  }
  if (res.outsideChangedPx > 25) res.ok = false;
  if (res.invisible.length) res.ok = false;
  return res;
}

// ------------------------------------------------------------------ geração + auditoria
export async function loadResponseFull(userId, responseId) {
  const row = await one(`SELECT r.*, rq.patient_id, rq.data rqdata FROM form_responses r JOIN form_requests rq ON rq.id=r.request_id WHERE r.id=$1 AND r.owner_id=$2`, [responseId, userId]);
  if (!row) return null;
  const { rqdata, ...rest } = row;
  return { ...mapResponse(rest), request: open(rqdata) };
}

// Uma geração por vez para cada resposta (a automática, ao enviar, e a pedida pela terapeuta não se atropelam).
const running = new Map();
export function generateOutput(userId, responseId, opts = {}) {
  const prev = running.get(responseId) || Promise.resolve();
  const next = prev.catch(() => {}).then(() => generateOutputNow(userId, responseId, opts));
  running.set(responseId, next);
  next.finally(() => { if (running.get(responseId) === next) running.delete(responseId); }).catch(() => {});
  return next;
}

async function generateOutputNow(userId, responseId, { byUser = null } = {}) {
  const resp = await loadResponseFull(userId, responseId);
  if (!resp) throw new AppError(404, 'Resposta não encontrada.');
  const version = await loadVersion(userId, resp.version_id);
  if (!version || !version.blank_file_id) throw new AppError(409, 'A versão do documento não tem o arquivo base disponível.');
  const patient = await getPatient(userId, resp.patient_id);
  const blank = await getFile(userId, version.blank_file_id);
  const answers = effectiveAnswers(resp);
  const prefill = prefillFor(patient, resp.request, await therapistProfile(userId));
  const { values, unplaced } = fieldValuesFor(version, answers, prefill);

  const technical = { checks: [], problems: [], rows: [] };
  const check = (name, ok, detail = '') => technical.checks.push({ name, ok, detail });
  let filled, problems, pdfBuffer = null, readBack;
  try {
    if (version.source_type === 'pdf') {
      ({ buffer: filled, problems } = await fillPdfForm(blank.buffer, values));
      readBack = await readPdfForm(filled);
      const [h0, h1] = await Promise.all([pageContentHashes(blank.buffer), pageContentHashes(filled)]);
      check('Documento original preservado (conteúdo de todas as páginas idêntico ao original)', h0.length === h1.length && h0.every((h, i) => h === h1[i]), `${h1.length} páginas comparadas`);
      check('Mesmo número de páginas do original', readBack.pageCount === (version.pageCount || h0.length), `${readBack.pageCount} página(s)`);
      const overflow = await textOverflow(filled, values);
      for (const o of overflow) technical.problems.push({ level: 'pendente', field: o.field, text: `Campo "${o.field}": ${o.problem}.` });
      check('Texto dentro dos limites dos campos', !overflow.length, overflow.length ? `${overflow.length} campo(s) com texto longo` : '');
      const insp = await inspectPdfForm(filled);
      const vis = await visualCheck(blank.buffer, filled, insp, values);
      check('Inspeção visual: nada mudou fora dos campos', !vis.pageMismatch && vis.outsideChangedPx <= 25, `${vis.pagesCompared} página(s) renderizadas`);
      check('Inspeção visual: toda resposta inserida aparece no lugar do campo', !vis.invisible.length, vis.invisible.length ? `sem marca visível: ${vis.invisible.slice(0, 8).join(', ')}` : '');
      for (const f of vis.invisible) technical.problems.push({ level: 'erro', field: f, text: `A resposta do campo "${f}" não ficou visível no documento exportado.` });
      pdfBuffer = filled;
    } else {
      ({ buffer: filled, problems } = await fillDocxForm(blank.buffer, values));
      readBack = await readDocxForm(filled);
      const [s0, s1] = await Promise.all([docxStaticText(blank.buffer), docxStaticText(filled)]);
      check('Documento original preservado (todo o texto fora dos campos idêntico ao original)', s0 === s1);
      try {
        pdfBuffer = await docxToPdf(filled);
        check('Arquivo abre e converte para PDF sem erro', true);
      } catch (e) { check('Arquivo abre e converte para PDF sem erro', false, e.message); }
    }
  } catch (e) {
    throw new AppError(500, `Não foi possível preencher o documento original: ${e.message}`);
  }
  for (const p of problems) technical.problems.push({ level: 'erro', field: p.field, text: `Campo "${p.field}": ${p.problem}.` });

  // Linha a linha: pergunta → resposta original → campo de destino → o que está de fato no arquivo.
  let mismatches = 0, unanswered = 0;
  for (const b of version.blocks || []) {
    if (!answerable(b)) continue;
    const given = answers[b.id];
    const fields = blockFields(b);
    const inFile = answerFromFile(b, readBack.values);
    const expected = fieldValuesFor({ blocks: [b] }, { [b.id]: given }).values;
    const okFields = Object.entries(expected).every(([f, v]) => {
      const got = readBack.values[f];
      if (typeof v === 'boolean') return !!got === v;
      return String(got ?? '') === String(v ?? '');
    });
    if (!okFields && fields.length) mismatches++;
    if (isEmpty(given) && given !== false) unanswered++;
    technical.rows.push({
      block: b.id, number: b.number, question: b.text, original: displayAnswer(b, resp.answers?.[b.id]), edited: resp.edits?.[b.id] ? displayAnswer(b, resp.edits[b.id].value) : null,
      target: fields.join(', ') || '(sem campo no original)', inserted: displayAnswer(b, given), inFile: inFile === undefined ? '' : displayAnswer(b, inFile), ok: okFields || !fields.length,
    });
  }
  check('Cada resposta está no campo correto, sem trocas, perdas ou alterações (lido de volta do arquivo exportado)', mismatches === 0, mismatches ? `${mismatches} divergência(s)` : `${technical.rows.length} pergunta(s) conferidas`);
  // Nenhum campo fora do mapeamento pode ter recebido conteúdo.
  const mapped = new Set((version.blocks || []).flatMap(blockFields));
  const stray = Object.entries(readBack.values).filter(([f, v]) => !mapped.has(f) && !isEmpty(v));
  check('Nenhum campo não mapeado recebeu conteúdo', !stray.length, stray.length ? stray.map(([f]) => f).slice(0, 8).join(', ') : '');
  for (const u of unplaced) technical.problems.push({ level: 'pendente', block: u.block, text: `Resposta registrada no sistema, mas ${u.reason}.` });

  // Camada inteligente (sobre o conteúdo lido do arquivo exportado).
  const intelligent = { issues: [], summary: '', ran: false };
  const settings = await getSettings(userId);
  if (settings.ai.enabled && aiInfo().configured && (!settings.ai.requireConsent || patient.consentAi?.granted)) {
    try {
      const pseudo = makePseudo(patient, settings);
      const text = technical.rows.map((r) => `[${r.block}] ${r.number ? `${r.number}. ` : ''}${r.question}\nResposta no documento: ${r.inFile || '(sem resposta)'}`).join('\n\n');
      const out = await ai.validateFormAnswers({ userId, formsText: pseudo.encode(`# ${version.template?.name || 'Questionário'}\n\n${text}`) });
      intelligent.issues = (out.issues || []).map((i) => ({ ...i, problem: pseudo.decode(i.problem), suggestion_for_therapist: pseudo.decode(i.suggestion_for_therapist), question_for_family: pseudo.decode(i.question_for_family) }))
        .filter((i) => technical.rows.some((r) => r.block === i.question_id));
      intelligent.summary = pseudo.decode(out.summary || '');
      intelligent.ran = true;
    } catch (e) { intelligent.error = e.message; }
  } else intelligent.error = 'Análise inteligente não executada (IA desativada ou sem consentimento para esta criança).';

  const techFail = technical.checks.some((c) => !c.ok && !/limites dos campos|converte para PDF/.test(c.name)) || technical.problems.some((p) => p.level === 'erro');
  const pending = !techFail && (technical.problems.length || unanswered || intelligent.issues.some((i) => i.severity !== 'baixa') || !intelligent.ran || technical.checks.some((c) => !c.ok));
  const status = techFail ? 'erro_documento' : pending ? 'pendente_revisao' : 'aprovado';

  const seq = (await one('SELECT COALESCE(max(seq),0)+1 n FROM form_outputs WHERE response_id=$1', [responseId])).n;
  const today = new Date().toISOString().slice(0, 10);
  const safe = (s) => String(s || '').normalize('NFC').replace(/[^\p{L}\p{N} ._-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const base = safe(`${version.code} ${version.template?.name || 'Questionario'} - ${patientName(patient)} - ${today} - v${seq}`);
  const ext = version.source_type;
  const mime = ext === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const file = await saveFile(userId, { filename: `${base}.${ext}`, mime, buffer: filled });
  let pdfFile = null;
  if (ext === 'pdf') pdfFile = file;
  else if (pdfBuffer) pdfFile = await saveFile(userId, { filename: `${base}.pdf`, mime: 'application/pdf', buffer: pdfBuffer });
  const audit = {
    status, statusLabel: AUDIT_LABEL[status], checkedAt: new Date().toISOString(), versionNumber: version.version, templateCode: version.code, templateName: version.template?.name,
    filename: `${base}.${ext}`, technical, intelligent, unanswered, mismatches, byUser,
  };
  const row = await one(`INSERT INTO form_outputs(owner_id, response_id, seq, file_id, pdf_file_id, audit_status, data) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, seq, audit_status, file_id, pdf_file_id, approved_at, created_at`,
    [userId, responseId, seq, file.id, pdfFile?.id || null, status, seal(audit)]);
  // Organização no prontuário: o documento preenchido entra nos documentos da criança (nunca sobrescreve).
  await q('INSERT INTO patient_files(owner_id, patient_id, file_id, doc_date, data) VALUES ($1,$2,$3,$4,$5)',
    [userId, resp.patient_id, file.id, today, seal({ filename: `${base}.${ext}`, title: `${version.template?.name || 'Questionário'} — preenchido pelos responsáveis (v${seq})`, description: `Auditoria: ${AUDIT_LABEL[status]}. Gerado a partir do documento original ${version.code} versão ${version.version}.`, source: 'questionario', output_id: row.id })]);
  return { ...row, ...audit };
}

export function mapOutput(row) {
  if (!row) return null;
  const { data, ...rest } = row;
  return { ...rest, ...open(data) };
}

export async function latestOutputs(userId, responseIds) {
  if (!responseIds.length) return new Map();
  const rows = (await q(`SELECT DISTINCT ON (response_id) * FROM form_outputs WHERE owner_id=$1 AND response_id = ANY($2) ORDER BY response_id, seq DESC`, [userId, responseIds])).rows;
  return new Map(rows.map((r) => [r.response_id, mapOutput(r)]));
}

export { log };
