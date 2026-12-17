// Fluxo de importação de avaliações já realizadas:
// extração local → identificação local → (IA com texto pseudonimizado) → prévia para revisão → confirmação.
import { q, one } from '../db/pool.js';
import { open, seal } from '../lib/crypto.js';
import { log } from '../lib/http.js';
import { getFile, mapPatient, getTemplate } from './repo.js';
import { getSettings } from './settings.js';
import { extractDocument, textFingerprint, shingles, similarity, normalizeForCompare } from './importExtract.js';
import { formAnswersText } from './forms/formAnswers.js';
import { identifyLocally, matchPatients, buildPseudo, findDates } from './importIdentify.js';
import { normalizeImage, pdfPagesAsPng } from './ocr.js';
import { analyzeImport, transcribeDocument } from '../ai/tasks.js';
import { aiInfo } from '../ai/provider.js';
import { fieldCatalog, fieldByKey, STEP_ORDER, REPORT_KINDS } from '../../shared/schema.js';

const KINDS = REPORT_KINDS.map((k) => k.v);
const slug = (s) => String(s || 'secao').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'secao';
const ws = (s) => String(s || '').replace(/\s+/g, ' ').trim();

export async function loadImport(userId, id) {
  const row = await one('SELECT * FROM imports WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!row) return null;
  const { data, ...rest } = row;
  return { ...rest, ...open(data) };
}

async function saveImport(userId, id, patch, columns = {}) {
  const cur = await one('SELECT data FROM imports WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!cur) return;
  const data = { ...open(cur.data), ...patch };
  const sets = ['data=$3', 'version=version+1', 'updated_at=now()'];
  const params = [id, userId, seal(data)];
  for (const [c, v] of Object.entries(columns)) { params.push(v); sets.push(`${c}=$${params.length}`); }
  await q(`UPDATE imports SET ${sets.join(', ')} WHERE id=$1 AND owner_id=$2`, params);
}

async function allPatients(userId) {
  return (await q('SELECT * FROM patients WHERE owner_id=$1', [userId])).rows.map(mapPatient);
}

async function readyTemplates(userId) {
  const rows = (await q(`SELECT * FROM templates WHERE owner_id=$1 AND status='pronto' ORDER BY is_default DESC, created_at DESC`, [userId])).rows;
  return rows.map((r) => {
    const t = open(r.data);
    return { id: r.id, kind: r.kind, name: t.name, sections: (t.structure?.sections || []).map((s) => ({ key: s.key, title: s.title, type: s.type })) };
  }).filter((t) => t.sections.length);
}

// ---------------- regras locais (sem IA) ----------------
function localKind(text) {
  const head = normalizeForCompare(text.slice(0, 1500));
  if (/\breavalia/.test(head)) return 'reavaliacao';
  if (/relatorio de evolucao|relatorio evolutivo|\bevolucao terapeutica|relatorio de acompanhamento|\bevolucao\b/.test(head)) return 'evolucao';
  if (/\bavalia/.test(head)) return 'avaliacao_inicial';
  return 'outro';
}

const isHeading = (l) => {
  const t = l.trim();
  if (!t || t.length > 90 || /[.;,]$/.test(t) || t.includes('|')) return false;
  if (/^\d{1,2}(\.\d{1,2})*[.)]?\s+\p{Lu}/u.test(t)) return true;
  const letters = t.replace(/[^\p{L}]/gu, '');
  return letters.length >= 4 && letters === letters.toUpperCase() && t.split(' ').length <= 10;
};

function localSections(lines) {
  const secs = [];
  let cur = null;
  lines.forEach((l, i) => {
    if (isHeading(l) && i > 0) {
      if (cur) cur.end_line = i;
      cur = { title: l.trim(), heading_line: i + 1, start_line: i + 2, end_line: lines.length, type: /identifica/i.test(l) ? 'identificacao' : /objetiv/i.test(l) ? 'objetivos' : 'texto', template_section_key: '', confidence: 'baixa' };
      secs.push(cur);
    }
  });
  if (!secs.length) return [{ title: 'Conteúdo do documento', heading_line: 0, start_line: 1, end_line: lines.length, type: 'texto', template_section_key: '', confidence: 'baixa' }];
  return secs;
}

// Recorta o texto original das faixas de linhas, sem alterar palavras.
function sliceLines(lines, s, e) {
  const a = Math.max(1, s), b = Math.min(lines.length, e);
  if (!a || b < a) return '';
  return lines.slice(a - 1, b).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Confere um trecho citado pela IA contra o texto original e devolve o trecho original correspondente.
export function verifyExcerpt(lines, encLines, s, e, excerpt) {
  const a = Math.max(1, Math.min(s || 1, lines.length)), b = Math.max(a, Math.min(e || a, lines.length));
  const orig = ws(lines.slice(a - 1, b).join(' '));
  const enc = ws(encLines.slice(a - 1, b).join(' '));
  const ex = ws(excerpt);
  if (!ex) return null;
  if (ex === enc) return orig;
  if (!/\[[A-ZÇÃÁÉÍÓÚÊ ]+\d*\]/.test(ex)) return orig.includes(ex) ? ex : null;
  // Trecho com marcadores: os marcadores viram curingas e o trecho real é lido do original.
  const pattern = ex.split(/\[[A-ZÇÃÁÉÍÓÚÊ ]+\d*\]/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.{1,80}?)');
  const m = orig.match(new RegExp(pattern));
  return m ? m[0] : null;
}


// Extração do texto (local) com a leitura avançada opcional pela IA quando a leitura de imagem sai fraca.
export async function extractWithVision(userId, file, { allowVision = false, aiReady = false } = {}) {
  let ex = await extractDocument(file.buffer, file.filename, file.mime);
  const warnings = [];
  // Leitura avançada pela IA: somente se a terapeuta autorizou neste envio e a leitura local foi fraca.
  const weak = ex.chars < 40 || (ex.method === 'ocr' && (ex.ocrConfidence ?? 100) < 60);
  if (weak && allowVision && aiReady && ['image', 'pdf'].includes(ex.type)) {
    const blocks = ex.type === 'pdf'
      ? [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: file.buffer.toString('base64') } }]
      : [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: (await normalizeImage(file.buffer, { maxSide: 2000 }).then((b) => import('sharp').then((s) => s.default(b).jpeg({ quality: 82 }).toBuffer()))).toString('base64') } }];
    const tr = await transcribeDocument({ userId, blocks });
    ex = { ...ex, lines: tr.lines.map((l) => String(l).trimEnd()), method: 'ia_transcricao', chars: tr.lines.join('').replace(/\s/g, '').length };
    ex.text = ex.lines.join('\n');
    warnings.push({ level: 'alta', text: 'O texto foi transcrito pela IA a partir da imagem (leitura avançada). Compare com o documento original antes de salvar.' });
    if (tr.illegible?.length) warnings.push({ level: 'alta', text: `Trechos ilegíveis: ${tr.illegible.slice(0, 5).join('; ')}` });
    if (tr.notes) warnings.push({ level: 'media', text: `Leitura: ${tr.notes}` });
  } else if (weak && ex.method === 'ocr') {
    warnings.push({ level: 'alta', text: `A leitura da imagem teve baixa qualidade (confiança ${ex.ocrConfidence ?? 0}%). Confira o texto com atenção${aiReady ? ' ou reenvie marcando "Leitura avançada pela IA"' : ''}.` });
  }
  // Avaliação antiga preenchida no próprio formulário: as respostas estão nos campos, não no texto da página.
  const fa = await formAnswersText(userId, file.buffer, ex.type).catch(() => null);
  if (fa) {
    ex = { ...ex, lines: [...ex.lines, '', ...fa.lines] };
    ex.text = ex.lines.join('\n');
    ex.chars = ex.text.replace(/\s/g, '').length;
    ex.formAnswers = { matched: fa.matched, answers: fa.answers };
    warnings.push({ level: 'media', text: fa.matched ? `${fa.answers} resposta(s) lidas dos campos preenchidos do formulário e associadas às perguntas de "${fa.matched}".` : `${fa.answers} campo(s) preenchido(s) lidos do formulário (sem modelo correspondente na biblioteca: aparecem pelo nome do campo).` });
  }
  if (ex.chars < 40) throw new Error(ex.method === 'ocr' ? 'Não foi possível ler texto suficiente neste arquivo. Envie uma imagem mais nítida (boa luz, sem sombras, documento inteiro e reto) ou o arquivo original em Word/PDF.' : 'O arquivo não contém texto suficiente para importar.');
  if (ex.method === 'ocr' && !weak) warnings.push({ level: 'media', text: `Texto lido de imagem por OCR (confiança média ${ex.ocrConfidence}%). Nomes, números e datas podem ter pequenos erros de leitura — confira com o original.` });

  return { ex, warnings };
}

// ---------------- processamento em segundo plano ----------------
const queue = [];
let active = 0;
export function enqueueImport(userId, id) {
  queue.push([userId, id]);
  pump();
}
function pump() {
  while (active < 2 && queue.length) {
    const [u, i] = queue.shift();
    active++;
    processImport(u, i).catch((e) => log('error', 'import failed', { id: i, error: e.message })).finally(() => { active--; pump(); });
  }
}

export async function recoverStaleImports() {
  await q(`UPDATE imports SET status='erro', data=data WHERE status='processando' AND updated_at < now() - interval '20 minutes'`);
}

export async function processImport(userId, id) {
  const imp = await loadImport(userId, id);
  if (!imp || imp.status !== 'processando') return;
  try {
    const settings = await getSettings(userId);
    const file = await getFile(userId, imp.file_id);
    const aiReady = settings.ai.enabled && aiInfo().configured;
    const { ex, warnings } = await extractWithVision(userId, file, { allowVision: imp.allowVision, aiReady });
    const lines = ex.lines;
    const local = identifyLocally(lines);
    const patients = await allPatients(userId);
    const matches = matchPatients(patients, ex.text, local);
    const preset = imp.patient_id ? patients.find((p) => p.id === imp.patient_id) : null;
    const fingerprint = textFingerprint(ex.text);

    // ---------- IA (texto pseudonimizado) ----------
    let analysis = null;
    let aiNote = null;
    const top = preset || (matches[0] && matches[0].confidence !== 'baixa' ? patients.find((p) => p.id === matches[0].id) : null);
    const consentBlocked = settings.ai.requireConsent && top && !top.consentAi?.granted;
    if (!aiReady) aiNote = settings.ai.enabled ? 'A IA não está configurada no servidor: a divisão em seções foi feita por regras simples.' : 'A IA está desativada nas configurações: a divisão em seções foi feita por regras simples.';
    else if (consentBlocked) aiNote = 'Esta criança não tem consentimento registrado para uso de IA: a divisão em seções foi feita por regras simples.';
    else {
      const pseudo = buildPseudo({
        childNames: [local.childName, top?.name, ...matches.filter((m) => m.confidence !== 'baixa').map((m) => m.name)].filter(Boolean),
        guardianNames: [...local.guardians.map((g) => g.name), ...(top?.guardians || []).map((g) => g.name)].filter(Boolean),
        birthDates: [local.birthDate?.iso, top?.birthDate].filter(Boolean),
        school: top?.school || '',
      });
      const enc = lines.map((l) => pseudo.encode(l));
      const templates = await readyTemplates(userId);
      const numbered = enc.map((l, i) => `L${i + 1}: ${l}`).join('\n').slice(0, 150000);
      const out = await analyzeImport({ userId, numberedText: numbered, templates, catalog: fieldCatalog(STEP_ORDER) });
      analysis = { ...out, enc, templates };
    }

    const proposal = buildProposal({ lines, local, matches, preset, analysis, text: ex.text });
    if (aiNote) proposal.warnings.unshift({ level: 'info', text: aiNote });
    proposal.warnings.unshift(...warnings);
    const duplicates = await checkDuplicates(userId, { id, file_sha256: imp.file_sha256, text_fingerprint: fingerprint, text: ex.text }, proposal.patient.id, proposal.kind, proposal.assessment_date);

    await saveImport(userId, id, {
      lines, method: ex.method, pages: ex.pages, ocrConfidence: ex.ocrConfidence, type: ex.type,
      local, matches, proposal, duplicates, ai_used: !!analysis, processed_at: new Date().toISOString(), error: null,
    }, { status: 'revisao', text_fingerprint: fingerprint, patient_id: proposal.patient.id || null });
  } catch (e) {
    log('error', 'import processing failed', { id, error: e.message });
    await saveImport(userId, id, { error: e.status ? e.message : (e.message || 'Falha ao processar o arquivo.') }, { status: 'erro' });
  }
}

function buildProposal({ lines, local, matches, preset, analysis, text }) {
  const warnings = [];
  const a = analysis;
  // ---------- criança ----------
  let patient;
  if (preset) {
    patient = { mode: 'existing', id: preset.id, name: preset.name || preset.identifier, confidence: 'escolhida', reasons: ['escolhida ao enviar o arquivo'] };
    if (local.childName && normalizeForCompare(local.childName) !== normalizeForCompare(preset.name) && !normalizeForCompare(preset.name).includes(normalizeForCompare(local.childName).split(' ')[0])) {
      warnings.push({ level: 'alta', text: `O nome no documento ("${local.childName}") parece diferente da criança escolhida (${preset.name || preset.identifier}). Confirme antes de salvar.` });
    }
  } else if (matches[0] && matches[0].confidence !== 'baixa' && (!matches[1] || matches[0].score - matches[1].score >= 25)) {
    patient = { mode: 'existing', id: matches[0].id, name: matches[0].name, confidence: matches[0].confidence, reasons: matches[0].reasons };
    if (matches[0].confidence === 'média') warnings.push({ level: 'media', text: `Criança identificada com confiança média (${matches[0].reasons.join(', ')}). Confirme se é ${matches[0].name}.` });
  } else if (matches.length > 1 && matches[0].confidence !== 'baixa') {
    patient = { mode: 'choose', id: null, name: '', confidence: 'baixa', reasons: [] };
    warnings.push({ level: 'alta', text: `Mais de uma criança cadastrada é compatível com o documento (${matches.slice(0, 3).map((m) => m.name).join(', ')}). Escolha a correta.` });
  } else if (local.childName) {
    patient = { mode: 'new', id: null, name: local.childName, birthDate: local.birthDate?.iso || '', sex: local.sex || '', school: local.school || '', diagnosis: local.diagnosis || '', startDate: local.startDate || '', frequency: local.frequency || '', guardians: local.guardians.map(({ name, relation, phone }) => ({ name, relation, phone: phone || '', email: '' })), confidence: 'nova', reasons: ['nenhuma criança cadastrada corresponde ao documento'] };
    warnings.push({ level: 'media', text: `Nenhuma criança cadastrada corresponde a "${local.childName}". Será criado um cadastro novo — confira o nome e a data de nascimento.` });
    if (matches[0]) warnings.push({ level: 'media', text: `Possível correspondência fraca: ${matches[0].name} (${matches[0].reasons.join(', ')}).` });
  } else {
    patient = { mode: 'choose', id: null, name: '', confidence: 'baixa', reasons: [] };
    warnings.push({ level: 'alta', text: 'Não foi possível identificar a criança no documento. Escolha uma criança cadastrada ou crie um cadastro.' });
  }
  if (!local.birthDate && patient.mode === 'new') warnings.push({ level: 'media', text: 'Data de nascimento não encontrada no documento.' });

  // ---------- tipo, modelo, data ----------
  let kind = a && KINDS.includes(a.kind_guess) ? a.kind_guess : localKind(text);
  const kindConfidence = a ? a.kind_confidence : 'baixa';
  if (kindConfidence !== 'alta') warnings.push({ level: 'media', text: `Tipo de documento identificado com confiança ${kindConfidence}${a?.kind_rationale ? ` (${a.kind_rationale})` : ''}. Confira.` });
  if (a && a.is_assessment_document === false) warnings.push({ level: 'alta', text: 'Este arquivo não parece ser uma avaliação ou relatório de terapia ocupacional. Confira se é o arquivo certo.' });
  const tpl = a && a.template_index >= 0 ? a.templates[a.template_index] : null;
  const templateId = tpl?.id || null;
  if (a && !tpl) warnings.push({ level: 'info', text: 'O documento não corresponde a nenhum modelo cadastrado. As seções serão mantidas como estão no original.' });
  else if (tpl && a.template_confidence !== 'alta') warnings.push({ level: 'media', text: `Modelo "${tpl.name}" identificado com confiança ${a.template_confidence}. Confira.` });

  let date = '', dateConfidence = 'baixa', dateEvidence = '';
  if (a?.assessment_date && /^\d{4}-\d{2}-\d{2}$/.test(a.assessment_date)) {
    const line = lines[(a.assessment_date_line || 0) - 1] || '';
    const found = findDates(line).some((d) => d.iso === a.assessment_date) || findDates(text).some((d) => d.iso === a.assessment_date);
    if (found && a.assessment_date !== local.birthDate?.iso) { date = a.assessment_date; dateConfidence = a.assessment_date_confidence; dateEvidence = line.trim(); }
    else warnings.push({ level: 'alta', text: 'A data sugerida pela IA não foi encontrada no texto e foi descartada.' });
  }
  if (!date && local.assessmentDate) { date = local.assessmentDate.iso; dateConfidence = local.assessmentDate.how === 'rótulo' ? 'alta' : 'média'; dateEvidence = (lines[local.assessmentDate.line] || '').trim(); }
  if (!date) warnings.push({ level: 'alta', text: 'Data da avaliação não encontrada no documento. Informe a data antes de salvar.' });
  else if (dateConfidence !== 'alta') warnings.push({ level: 'media', text: `Data da avaliação identificada com confiança ${dateConfidence} ("${dateEvidence.slice(0, 80)}"). Confira.` });

  // ---------- seções (texto recortado do original) ----------
  const raw = (a?.sections?.length ? a.sections : localSections(lines))
    .map((s) => ({ ...s, start_line: Number(s.start_line) || 0, end_line: Number(s.end_line) || 0, heading_line: Number(s.heading_line) || 0 }))
    .filter((s) => s.start_line >= 1 && s.end_line >= s.start_line)
    .sort((x, y) => x.start_line - y.start_line);
  const used = new Set();
  const tplKeys = new Set((tpl?.sections || []).map((s) => s.key));
  const covered = new Array(lines.length).fill(false);
  let lastEnd = 0;
  const sections = [];
  for (const s of raw) {
    const start = Math.max(s.start_line, lastEnd + 1);
    if (start > s.end_line) continue;
    if (s.heading_line) covered[s.heading_line - 1] = true;
    for (let i = start; i <= Math.min(s.end_line, lines.length); i++) covered[i - 1] = true;
    lastEnd = Math.min(s.end_line, lines.length);
    const content = sliceLines(lines, start, s.end_line);
    const title = s.heading_line ? lines[s.heading_line - 1].trim() : (s.title || 'Texto');
    let key = tplKeys.has(s.template_section_key) ? s.template_section_key : slug(title.replace(/^\d+(\.\d+)*[.)]?\s*/, ''));
    let k = key, n = 2;
    while (used.has(k)) k = `${key}_${n++}`;
    used.add(k);
    sections.push({ key: k, title, type: s.type || 'texto', content, template_section_key: tplKeys.has(s.template_section_key) ? s.template_section_key : '', confidence: s.confidence || 'baixa', lines: [start, lastEnd], include: true });
  }
  // Trechos que não ficaram em nenhuma seção: nada é descartado sem a terapeuta ver.
  const unassigned = [];
  let run = null;
  covered.forEach((c, i) => {
    if (!c && lines[i].trim()) { if (run && run.end === i) run.end = i + 1; else { run = { start: i + 1, end: i + 1 }; unassigned.push(run); } }
  });
  const leftovers = unassigned.map((r) => ({ lines: [r.start, r.end], text: sliceLines(lines, r.start, r.end), header: r.end < (sections[0]?.lines?.[0] || 0) }));
  const significant = leftovers.filter((l) => !l.header && l.text.replace(/\s/g, '').length > 15);
  if (significant.length) warnings.push({ level: 'media', text: `${significant.length} trecho(s) do documento não foram atribuídos a nenhuma seção. Revise em "Trechos não atribuídos" e inclua se forem relevantes.` });
  for (const u of a?.unrecognized || []) warnings.push({ level: 'media', text: `Trecho não reconhecido com segurança (linhas ${u.start_line}–${u.end_line}): ${u.reason}` });
  for (const w of a?.warnings || []) warnings.push({ level: 'media', text: w });
  if (tpl) {
    const missingSecs = tpl.sections.filter((s) => s.type !== 'assinatura' && s.type !== 'identificacao' && !sections.some((x) => x.template_section_key === s.key));
    if (missingSecs.length) warnings.push({ level: 'info', text: `Seções do modelo ausentes neste documento: ${missingSecs.map((s) => s.title).join(', ')}.` });
  }

  // ---------- campos do formulário (somente trechos literais conferidos) ----------
  const fields = [];
  for (const f of a?.fields || []) {
    const def = fieldByKey(f.field_key);
    if (!def) continue;
    if (def.type === 'select') {
      if (f.kind !== 'interpretado' || !def.options.includes(f.option)) continue;
      fields.push({ field_key: def.key, label: `${def.groupLabel} › ${def.label}`, type: 'select', value: f.option, kind: 'interpretado', verified: false, evidence: verifyExcerpt(lines, a.enc, f.start_line, f.end_line, f.excerpt) || '', include: false, lines: [f.start_line, f.end_line] });
      continue;
    }
    if (!['text', 'line'].includes(def.type)) continue;
    const v = verifyExcerpt(lines, a.enc, f.start_line, f.end_line, f.excerpt);
    const ex = fields.find((x) => x.field_key === def.key);
    if (ex && v) { ex.value = `${ex.value}\n\n${v}`; continue; }
    fields.push({ field_key: def.key, label: `${def.groupLabel} › ${def.label}`, type: def.type, value: v || ws(f.excerpt), kind: 'literal', verified: !!v, include: !!v, lines: [f.start_line, f.end_line] });
  }
  const unverified = fields.filter((f) => f.kind === 'literal' && !f.verified).length;
  if (unverified) warnings.push({ level: 'media', text: `${unverified} trecho(s) sugeridos para o formulário não conferem com o texto original e ficaram desmarcados.` });
  const instruments = (a?.instruments || []).filter((i) => i.name).map((i) => i.name);

  const title = a?.document_title || (lines.find((l) => /relat[óo]rio|avalia/i.test(l) && l.length < 120) || '').trim();
  return {
    patient, kind, kind_confidence: kindConfidence, template_id: templateId, template_name: tpl?.name || '', template_confidence: a?.template_confidence || null,
    assessment_date: date, date_confidence: dateConfidence, date_evidence: dateEvidence,
    title, sections, leftovers, fields, instruments, summary: a?.summary || '', warnings,
  };
}

// ---------------- duplicidade ----------------
export async function checkDuplicates(userId, imp, patientId, kind, date) {
  const out = [];
  const sameFile = await one(`SELECT id, report_id FROM imports WHERE owner_id=$1 AND file_sha256=$2 AND status='concluido' AND id<>$3 LIMIT 1`, [userId, imp.file_sha256, imp.id]);
  if (sameFile) out.push({ type: 'arquivo_identico', level: 'bloqueio', report_id: sameFile.report_id, text: 'Este mesmo arquivo já foi importado anteriormente.' });
  const attached = await one(`SELECT pf.patient_id FROM patient_files pf JOIN files f ON f.id=pf.file_id WHERE pf.owner_id=$1 AND f.sha256=$2
    AND NOT EXISTS (SELECT 1 FROM imports i WHERE i.id=$3 AND i.file_id=f.id) LIMIT 1`, [userId, imp.file_sha256, imp.id]);
  if (attached && !sameFile) out.push({ type: 'arquivo_ja_anexado', level: 'aviso', patient_id: attached.patient_id, text: 'Este arquivo já está anexado aos documentos de um prontuário.' });
  if (imp.text_fingerprint) {
    const sameText = await one(`SELECT id, report_id FROM imports WHERE owner_id=$1 AND text_fingerprint=$2 AND status='concluido' AND id<>$3 AND file_sha256<>$4 LIMIT 1`, [userId, imp.text_fingerprint, imp.id, imp.file_sha256]);
    if (sameText) out.push({ type: 'texto_identico', level: 'bloqueio', report_id: sameText.report_id, text: 'Um documento com o mesmo texto (em outro arquivo ou formato) já foi importado.' });
  }
  if (patientId) {
    const reps = (await q('SELECT id, kind, assessment_date, status, content FROM reports WHERE owner_id=$1 AND patient_id=$2', [userId, patientId])).rows;
    const mine = shingles(imp.text || '');
    for (const r of reps) {
      if (out.some((d) => d.report_id === r.id)) continue;
      const c = r.content ? open(r.content) : null;
      const txt = (c?.sections || []).filter((s) => s.type !== 'identificacao').map((s) => s.content).join('\n');
      const sim = txt ? similarity(mine, shingles(txt)) : 0;
      if (sim >= 0.6) out.push({ type: 'conteudo_semelhante', level: 'bloqueio', report_id: r.id, similarity: Math.round(sim * 100), text: `O conteúdo é ${Math.round(sim * 100)}% igual a um relatório já cadastrado desta criança (${r.assessment_date ? r.assessment_date.split('-').reverse().join('/') : 'sem data'}).` });
      else if (date && r.assessment_date === date) out.push({ type: 'mesma_data', level: 'aviso', report_id: r.id, text: `Já existe um relatório desta criança com a mesma data (${date.split('-').reverse().join('/')}).` });
    }
  }
  return out;
}

export function importSummary(i) {
  return {
    id: i.id, status: i.status, created_at: i.created_at, updated_at: i.updated_at, patient_id: i.patient_id, report_id: i.report_id,
    filename: i.filename, size: i.size, method: i.method || null, error: i.error || null,
    patient_name: i.proposal?.patient?.name || '', kind: i.proposal?.kind || null, assessment_date: i.proposal?.assessment_date || null,
    warnings: (i.proposal?.warnings || []).filter((w) => w.level === 'alta').length, duplicates: (i.duplicates || []).length,
  };
}

export { getTemplate };
