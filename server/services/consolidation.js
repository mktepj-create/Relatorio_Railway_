// Relatório consolidado: leitura individual de cada documento-fonte e cruzamento de todas as informações.
// Princípios: tudo o que a IA extrai é conferido contra o texto original (citação literal); pontuações que não
// aparecem no documento são descartadas; nomes e data de nascimento nunca vão para a IA.
import crypto from 'node:crypto';
import { q, one } from '../db/pool.js';
import { open, seal } from '../lib/crypto.js';
import { AppError, log } from '../lib/http.js';
import { getFile, getPatient, getReport, getTemplate } from './repo.js';
import { getSettings } from './settings.js';
import { identifyLocally, buildPseudo, findDates } from './importIdentify.js';
import { normalizeForCompare } from './importExtract.js';
import { extractWithVision, verifyExcerpt } from './importer.js';
import { aiInfo } from '../ai/provider.js';
import { readSource, consolidateSources, templateBrief, domainLabel } from '../ai/tasks.js';
import { makePseudo } from '../ai/pseudonymize.js';
import { audit } from '../lib/audit.js';
import { tx } from '../db/pool.js';

const ws = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const fmt = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);

// ---------------- armazenamento ----------------
export async function loadSources(userId, reportId, { full = false } = {}) {
  const rows = (await q('SELECT * FROM report_sources WHERE owner_id=$1 AND report_id=$2 ORDER BY doc_date NULLS LAST, created_at', [userId, reportId])).rows;
  return rows.map((r) => {
    const { data, ...rest } = r;
    const d = open(data);
    if (!full) { delete d.lines; delete d.extraction; delete d.pseudoNames; }
    return { ...rest, ...d };
  });
}

async function saveSource(userId, id, patch, columns = {}) {
  const cur = await one('SELECT data FROM report_sources WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!cur) return;
  const data = { ...open(cur.data), ...patch };
  const sets = ['data=$3', 'version=version+1', 'updated_at=now()'];
  const params = [id, userId, seal(data)];
  for (const [c, v] of Object.entries(columns)) { params.push(v); sets.push(`${c}=$${params.length}`); }
  await q(`UPDATE report_sources SET ${sets.join(', ')} WHERE id=$1 AND owner_id=$2`, params);
}

export function sourceSummary(s) {
  const ex = s.extraction;
  return {
    id: s.id, kind: s.kind, status: s.status, file_id: s.file_id, origin_report_id: s.origin_report_id, doc_date: s.doc_date, created_at: s.created_at, updated_at: s.updated_at,
    filename: s.filename, title: s.title, method: s.method || null, ocrConfidence: s.ocrConfidence ?? null, error: s.error || null,
    document_type: s.document_type || null, author_role: s.author_role || null, coverage: s.coverage ?? null,
    counts: s.counts || null, warnings: s.warnings || [], patient_check: s.patient_check || null, patient_file_id: s.patient_file_id || null,
    ...(ex ? {} : {}),
  };
}

// ---------------- fila de leitura ----------------
const queue = [];
let active = 0;
export function enqueueSource(userId, id) { queue.push([userId, id]); pump(); }
function pump() {
  while (active < 2 && queue.length) {
    const [u, i] = queue.shift();
    active++;
    processSource(u, i).catch((e) => log('error', 'source failed', { id: i, error: e.message })).finally(() => { active--; pump(); });
  }
}
export async function recoverStaleSources() {
  const rows = (await q(`SELECT id, owner_id FROM report_sources WHERE status='processando' AND updated_at < now() - interval '20 minutes'`)).rows;
  for (const r of rows) await saveSource(r.owner_id, r.id, { error: 'A leitura foi interrompida (o servidor reiniciou). Clique em "Ler novamente".' }, { status: 'erro' });
}

// Texto de um relatório já existente na plataforma (importado: usa o texto original do documento).
function reportText(rep) {
  if (rep.imported?.original_text) return rep.imported.original_text;
  const secs = (rep.content?.sections || []).filter((s) => !s.hidden && s.type !== 'identificacao' && s.content?.trim());
  return [rep.content?.title || '', ...secs.flatMap((s) => [s.title.toUpperCase(), s.content, ''])].join('\n');
}

const containsLoose = (hay, needle) => {
  const n = normalizeForCompare(needle.replace(/\[[A-ZÇÃÁÉÍÓÚÊ ]+\d*\]/g, ' '));
  return n.length >= 3 && normalizeForCompare(hay.replace(/\[[A-ZÇÃÁÉÍÓÚÊ ]+\d*\]/g, ' ')).includes(n);
};

export async function processSource(userId, id) {
  const row = await one('SELECT * FROM report_sources WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!row || row.status !== 'processando') return;
  const src = { ...row, ...open(row.data) };
  try {
    const report = await getReport(userId, row.report_id);
    const patient = await getPatient(userId, report.patient_id);
    const settings = await getSettings(userId);
    const aiReady = settings.ai.enabled && aiInfo().configured;
    if (!settings.ai.enabled) throw new AppError(403, 'O uso da IA está desativado nas configurações. A leitura inteligente precisa da IA.');
    if (!aiInfo().configured) throw new AppError(503, 'A IA não está configurada no servidor (falta ANTHROPIC_API_KEY).');
    if (settings.ai.requireConsent && !patient.consentAi?.granted) throw new AppError(403, 'Esta criança não tem consentimento registrado para uso de IA.');

    // 1) Texto completo do documento.
    let lines; let method = 'texto'; let ocrConfidence = null; const warnings = [];
    if (row.kind === 'relatorio') {
      const origin = await getReport(userId, row.origin_report_id);
      lines = reportText(origin).replace(/\r/g, '').split('\n').map((l) => l.trimEnd());
    } else if (src.pre?.lines?.length) {
      // Texto já extraído no envio (identificação da criança): não lê o arquivo de novo.
      lines = src.pre.lines; method = src.pre.method; ocrConfidence = src.pre.ocrConfidence;
      warnings.push(...(src.pre.warnings || []));
    } else {
      const file = await getFile(userId, row.file_id);
      const r = await extractWithVision(userId, file, { allowVision: !!src.allowVision, aiReady });
      lines = r.ex.lines; method = r.ex.method; ocrConfidence = r.ex.ocrConfidence;
      warnings.push(...r.warnings);
    }
    const text = lines.join('\n');

    // 2) Conferência local: o documento é desta criança?
    const local = identifyLocally(lines);
    const pn = normalizeForCompare(patient.name);
    const ln = normalizeForCompare(local.childName);
    const patientCheck = { ok: true, notes: [] };
    if (ln && pn) {
      const pt = pn.split(' ').filter((t) => !STOP.has(t));
      const lt = ln.split(' ');
      if (!lt.includes(pt[0])) { patientCheck.ok = false; patientCheck.notes.push(`O documento cita "${local.childName}", diferente de ${patient.name}.`); }
    }
    if (local.birthDate?.iso && patient.birthDate && local.birthDate.iso !== patient.birthDate) {
      patientCheck.ok = false; patientCheck.notes.push(`Data de nascimento no documento (${fmt(local.birthDate.iso)}) diferente do cadastro (${fmt(patient.birthDate)}).`);
    }

    // 3) Pseudonimização (índices dos responsáveis iguais aos do cadastro).
    const guardianNames = (patient.guardians || []).map((g) => g.name || '');
    const extraGuardians = local.guardians.map((g) => g.name).filter((n) => !guardianNames.some((x) => normalizeForCompare(x) === normalizeForCompare(n)));
    const pseudo = buildPseudo({
      childNames: [patient.name, local.childName && local.childName !== patient.name ? local.childName : null].filter(Boolean),
      guardianNames, birthDates: [patient.birthDate, local.birthDate?.iso].filter(Boolean), school: patient.school || '',
      others: extraGuardians.map((n) => [n, 'o(a) responsável']),
    });
    const enc = lines.map((l) => pseudo.encode(l));

    // 4) Leitura completa pela IA, em partes quando o documento é muito longo.
    const numbered = enc.map((l, i) => `L${i + 1}: ${l}`);
    const chunks = [];
    let cur = [];
    let size = 0;
    for (const l of numbered) {
      if (size + l.length > 90000 && cur.length) { chunks.push(cur); cur = []; size = 0; }
      cur.push(l); size += l.length + 1;
    }
    if (cur.length) chunks.push(cur);
    const outs = [];
    for (let i = 0; i < chunks.length; i++) {
      outs.push(await readSource({ userId, numberedText: chunks[i].join('\n'), part: i + 1, parts: chunks.length, filename: src.filename || src.title || 'documento' }));
    }
    const first = outs[0];
    const disp = makePseudo(patient, settings);
    const encText = enc.join('\n');
    const rangeText = (a, b) => enc.slice(Math.max(0, (a || 1) - 1), Math.max(a || 1, b || a || 1)).join(' ');
    const check = (quote, a, b) => !!quote && (containsLoose(rangeText(a, b), quote) || containsLoose(encText, quote));
    // Trecho exatamente como está no original (com os nomes reais), para a terapeuta conferir.
    const original = (quote, a, b) => verifyExcerpt(lines, enc, a, b, quote) || ws(lines.slice(Math.max(0, (a || 1) - 1), Math.max(a || 1, b || a || 1)).join(' '));
    const items = outs.flatMap((o) => o.items).map((it, i) => { const v = check(it.quote, it.start_line, it.end_line); return { ...it, code: `i${i + 1}`, verified: v, quote_original: v ? original(it.quote, it.start_line, it.end_line) : null }; });
    const scores = outs.flatMap((o) => o.scores).map((s, i) => {
      const lineTxt = rangeText(s.start_line, s.end_line);
      const valueOk = !!s.value && (lineTxt.includes(s.value.trim()) || encText.includes(s.value.trim()));
      return { ...s, code: `s${i + 1}`, verified: valueOk };
    });
    const conclusions = outs.flatMap((o) => o.conclusions).map((c, i) => { const v = check(c.quote, c.start_line, c.end_line); return { ...c, code: `c${i + 1}`, verified: v, quote_original: v ? original(c.quote, c.start_line, c.end_line) : null }; });

    // 5) Cobertura: quanto do texto foi aproveitado pela leitura (títulos e linhas curtas não contam).
    const countable = new Set();
    enc.forEach((l, i) => { const t = l.trim(); if (t.length >= 25 && !(t === t.toUpperCase() && t.length < 70)) countable.add(i + 1); });
    const covered = new Set();
    for (const x of [...items, ...scores, ...conclusions]) {
      if (!x.verified) continue;
      for (let n = Math.max(1, x.start_line || 0); n <= Math.min(enc.length, x.end_line || x.start_line || 0); n++) covered.add(n);
    }
    const coverage = countable.size ? Math.round(([...countable].filter((n) => covered.has(n)).length / countable.size) * 100) : 100;
    if (coverage < 60) warnings.push({ level: 'alta', text: `A leitura aproveitou só ${coverage}% do texto do documento. Confira a leitura ou leia novamente.` });
    const unv = items.filter((x) => !x.verified).length + conclusions.filter((x) => !x.verified).length;
    if (unv) warnings.push({ level: 'media', text: `${unv} informação(ões) sem citação que confira com o original foram deixadas de fora da consolidação.` });
    const badScores = scores.filter((x) => !x.verified);
    if (badScores.length) warnings.push({ level: 'alta', text: `${badScores.length} pontuação(ões) não aparecem no documento como foram lidas e foram descartadas: ${badScores.map((x) => disp.decode(`${x.instrument} ${x.value}`)).join('; ')}.` });
    // "[CRIANÇA]" é, por definição, a própria criança: esse tipo de sinal é descartado. O restante é traduzido para a tela.
    const otherSignals = outs.flatMap((o) => o.other_child_signals || []).filter((x) => x && !/\[CRIANÇA\]/.test(x)).map((x) => disp.decode(x));
    if (otherSignals.length) { patientCheck.ok = false; patientCheck.notes.push(...otherSignals); }
    if (!patientCheck.ok) warnings.unshift({ level: 'alta', text: `Confira se este documento é desta criança: ${patientCheck.notes.join(' ')}` });
    for (const u of outs.flatMap((o) => o.unreadable || [])) warnings.push({ level: 'media', text: `Trecho ilegível ou cortado: ${disp.decode(u)}` });

    // 6) Data do documento: só se estiver escrita.
    let docDate = null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(first.document_date || '') && findDates(text).some((d) => d.iso === first.document_date) && first.document_date !== patient.birthDate) docDate = first.document_date;
    if (!docDate && row.kind === 'relatorio') docDate = (await one('SELECT assessment_date FROM reports WHERE id=$1', [row.origin_report_id]))?.assessment_date || null;
    if (!docDate && local.assessmentDate) docDate = local.assessmentDate.iso;
    if (!docDate) warnings.push({ level: 'media', text: 'Data do documento não encontrada no texto: a ordem cronológica pode ficar incompleta. Informe a data.' });

    const doubts = outs.flatMap((o) => o.doubts || []).map((d, i) => { const v = check(d.quote, d.start_line, d.end_line); return { ...d, code: `d${i + 1}`, verified: v, quote_original: v ? original(d.quote, d.start_line, d.end_line) : null }; });
    const blankFields = [...new Set([...outs.flatMap((o) => o.blank_fields || []), ...local.blank].map((x) => String(x).trim()).filter(Boolean))].slice(0, 30);
    const extraction = { document_type: first.document_type, author_role: first.author_role, period: first.period, summary: outs.map((o) => o.summary).filter(Boolean).join(' '), items, scores, conclusions, doubts, blank_fields: blankFields };
    await saveSource(userId, id, {
      lines, method, ocrConfidence, local: { childName: local.childName, birthDate: local.birthDate?.iso || null, sex: local.sex, school: local.school, diagnosis: local.diagnosis, startDate: local.startDate, frequency: local.frequency, guardians: local.guardians.map(({ name, relation, phone }) => ({ name, relation, phone: phone || '' })), blank: local.blank }, patient_check: patientCheck,
      extraction, coverage, warnings, document_type: first.document_type, author_role: first.author_role,
      counts: { items: items.filter((x) => x.verified).length, scores: scores.filter((x) => x.verified).length, conclusions: conclusions.filter((x) => x.verified).length, discarded: unv + badScores.length },
      error: null, read_at: new Date().toISOString(), pre: null,
    }, { status: 'lido', doc_date: docDate });
    if (src.patient_file_id && docDate) await q('UPDATE patient_files SET doc_date=coalesce(doc_date,$3) WHERE id=$1 AND owner_id=$2', [src.patient_file_id, userId, docDate]);
    await refreshPatientFill(userId, row.report_id).catch((e) => log('error', 'patient fill failed', { error: e.message }));
  } catch (e) {
    log('error', 'source processing failed', { id, error: e.message });
    await saveSource(userId, id, { error: e instanceof AppError || /texto suficiente|imagem mais nítida/.test(e.message) ? e.message : 'Falha ao ler o documento. Tente "Ler novamente".' }, { status: 'erro' });
  }
}

// ---------------- texto das fontes para a IA ----------------
export const sourcesHash = (sources) => crypto.createHash('sha1').update(sources.filter((s) => s.status === 'lido').map((s) => `${s.id}:${s.read_at}:${s.doc_date || ''}`).sort().join('|')).digest('hex').slice(0, 16);

export function docMap(sources) {
  return sources.filter((s) => s.status === 'lido').map((s, i) => ({ code: `D${i + 1}`, source_id: s.id, title: s.title || s.filename, date: s.doc_date, type: s.document_type, author: s.author_role }));
}

// Lista completa (somente o que foi conferido com o original), documento por documento.
export function sourcesText(sources, { detail = true } = {}) {
  const map = docMap(sources);
  return map.map((m) => {
    const s = sources.find((x) => x.id === m.source_id);
    const ex = s.extraction || {};
    const head = `## ${m.code} — ${ex.document_type || 'documento'}${m.date ? ` de ${fmt(m.date)}` : ' (data não informada)'}${ex.author_role ? ` · autor: ${ex.author_role}` : ''}${ex.period ? ` · período: ${ex.period}` : ''}${s.patient_check?.ok === false ? ' · ATENÇÃO: pode não ser desta criança' : ''}`;
    const items = (ex.items || []).filter((x) => x.verified).map((x) => `${m.code}.${x.code} [${domainLabel(x.domain)} | ${x.basis}${x.date_ref ? ` | ${x.date_ref}` : ''} | ${x.importance}] ${x.statement}${detail ? ` — trecho: "${ws(x.quote).slice(0, 300)}"` : ''}`);
    const scores = (ex.scores || []).filter((x) => x.verified).map((x) => `${m.code}.${x.code} [pontuação] ${x.instrument}${x.measure ? ` — ${x.measure}` : ''}: ${x.value}${x.classification ? ` (${x.classification})` : ''}`);
    const concl = (ex.conclusions || []).filter((x) => x.verified).map((x) => `${m.code}.${x.code} [conclusão do profissional] ${ws(x.quote || x.text)}`);
    const doubts = (ex.doubts || []).filter((x) => x.verified).map((x) => `${m.code}.${x.code} [dúvida/pendência registrada] ${x.text}${detail ? ` — trecho: "${ws(x.quote).slice(0, 200)}"` : ''}`);
    const blanks = ex.blank_fields?.length ? `Campos/tópicos EM BRANCO neste documento: ${ex.blank_fields.join('; ')}` : '';
    return [head, ex.summary ? `Resumo: ${ex.summary}` : '', ...items, ...scores, ...concl, ...doubts, blanks].filter(Boolean).join('\n');
  }).join('\n\n');
}

export async function runConsolidation(userId, reportId) {
  const report = await getReport(userId, reportId);
  if (!report.consolidation) throw new AppError(400, 'Este relatório não é consolidado.');
  const sources = await loadSources(userId, reportId, { full: true });
  if (!sources.length) throw new AppError(400, 'Adicione ao menos um documento antes de consolidar.');
  if (sources.some((s) => s.status === 'processando')) throw new AppError(409, 'Ainda há documentos em leitura. Aguarde terminar para consolidar.');
  const ok = sources.filter((s) => s.status === 'lido');
  if (!ok.length) throw new AppError(400, 'Nenhum documento foi lido com sucesso. Leia novamente os documentos com problema.');
  const template = report.template_id ? await getTemplate(userId, report.template_id).catch(() => null) : null;
  const map = docMap(sources);
  const out = await consolidateSources({ userId, docsText: sourcesText(sources), templateBrief: templateBrief(template, null) });
  // Somente códigos que existem de fato.
  const valid = new Set();
  for (const m of map) {
    const s = sources.find((x) => x.id === m.source_id);
    valid.add(m.code);
    for (const x of [...(s.extraction?.items || []), ...(s.extraction?.scores || []), ...(s.extraction?.conclusions || []), ...(s.extraction?.doubts || [])]) if (x.verified) valid.add(`${m.code}.${x.code}`);
  }
  const clean = (arr) => (arr || []).filter((c) => valid.has(c) || valid.has(String(c).split('.')[0]));
  for (const k of ['themes', 'repeated', 'complementary', 'divergences', 'essential']) out[k] = (out[k] || []).map((x) => ({ ...x, evidence: clean(x.evidence) }));
  out.filled_gaps = (out.filled_gaps || []).map((g) => ({ ...g, missing_in: clean(g.missing_in), provided_by: clean(g.provided_by) })).filter((g) => g.provided_by.length);
  out.clarifications = (out.clarifications || []).map((x) => ({ ...x, doubt_in: clean(x.doubt_in), clarified_by: clean(x.clarified_by) })).filter((x) => x.clarified_by.length);
  out.timeline = (out.timeline || []).filter((t) => valid.has(t.doc) || !t.doc);
  const excluded = sources.filter((s) => s.status !== 'lido').map((s) => ({ id: s.id, title: s.title || s.filename, error: s.error }));
  return { result: out, doc_map: map, at: new Date().toISOString(), sources_hash: sourcesHash(sources), excluded };
}

// Bloco de documentos + consolidação acrescentado ao contexto clínico (tudo já pseudonimizado).
export function consolidationBlock(sources, consolidation) {
  if (!sources?.length) return '';
  const lines = ['\n# Documentos do histórico da criança (informações extraídas dos documentos originais e conferidas com o texto de cada um)', sourcesText(sources)];
  const c = consolidation?.result;
  if (c) {
    lines.push('\n# Consolidação entre os documentos');
    if (c.overview) lines.push(`Visão integrada: ${c.overview}`);
    if (c.timeline?.length) lines.push('Cronologia:', ...c.timeline.map((t) => `- ${t.date || 's/d'} (${t.doc}): ${t.event}`));
    for (const t of c.themes || []) lines.push(`- Tema ${domainLabel(t.domain)} [${t.status}] ${t.synthesis}${t.chronology ? ` | evolução: ${t.chronology}` : ''} (fontes: ${t.evidence.join(', ')})`);
    if (c.repeated?.length) lines.push('Informações repetidas entre documentos (mencionar uma única vez):', ...c.repeated.map((r) => `- ${r.description} (${r.evidence.join(', ')})`));
    if (c.complementary?.length) lines.push('Informações que se complementam:', ...c.complementary.map((r) => `- ${r.description} (${r.evidence.join(', ')})`));
    if (c.divergences?.length) lines.push('DIVERGÊNCIAS ENTRE DOCUMENTOS (não escolha um lado; use o esclarecimento da terapeuta, se houver, ou apresente como registrado e liste em pendências):', ...c.divergences.map((d) => `- ${d.description}: ${d.detail} (${d.evidence.join(', ')})`));
    if (c.filled_gaps?.length) lines.push('Lacunas de um documento preenchidas por outro (use a informação do documento que a traz; em branco não é divergência):', ...c.filled_gaps.map((g) => `- ${g.topic}: ${g.value} (em branco/ausente em ${g.missing_in.join(', ')}; informado em ${g.provided_by.join(', ')})`));
    if (c.clarifications?.length) lines.push('Dúvidas de um documento esclarecidas por outro (apresente o esclarecimento, situando no tempo quando for posterior):', ...c.clarifications.map((x) => `- ${x.doubt} (${x.doubt_in.join(', ')}) → ${x.resolution} (${x.clarified_by.join(', ')})`));
    if (c.essential?.length) lines.push('INFORMAÇÕES ESSENCIAIS — devem constar no relatório:', ...c.essential.map((e) => `- ${e.item} (${e.evidence.join(', ')})`));
    if (c.gaps?.length) lines.push('Lacunas (sem dados suficientes nos documentos):', ...c.gaps.map((g) => `- ${g.area}: ${g.why}`));
  }
  return lines.join('\n');
}

// Exibição: troca os marcadores pelos dados do cadastro (somente para a terapeuta, nunca para a IA).
export function decodeForDisplay(patient, settings, obj) {
  const map = [['[CRIANÇA]', patient?.name || patient?.identifier || 'a criança'], ['[ESCOLA]', patient?.school || 'a escola'],
    ['[DATA DE NASCIMENTO]', patient?.birthDate ? fmt(patient.birthDate) : 'data de nascimento'],
    ...(patient?.guardians || []).map((g, i) => [`[RESPONSÁVEL ${i + 1}]`, g.name || g.relation || 'responsável'])];
  const dec = (v) => {
    if (typeof v === 'string') { let t = v; for (const [k, r] of map) t = t.split(k).join(r); return t; }
    if (Array.isArray(v)) return v.map(dec);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, dec(x)]));
    return v;
  };
  const out = dec(obj);
  for (const x of [...(out?.items || []), ...(out?.conclusions || []), ...(out?.doubts || [])]) if (x.quote_original) x.quote = x.quote_original;
  for (const t of out?.result?.themes || []) t.domain_label = domainLabel(t.domain);
  return out;
}

// ---------------- auditoria determinística do relatório consolidado ----------------
export function consolidationChecks({ report, sources, corpus }) {
  const issues = [];
  const push = (i) => issues.push({ origin: 'sistema', severity: 'média', replacement: '', excerpt: '', section_key: '', ...i });
  if (!sources.length) push({ category: 'informacao_ausente', severity: 'alta', problem: 'Nenhum documento foi adicionado ao relatório consolidado.', suggestion: 'Adicione os documentos na etapa "Documentos".' });
  for (const s of sources) {
    const name = s.title || s.filename;
    if (s.status === 'processando') push({ category: 'informacao_ausente', severity: 'alta', problem: `O documento "${name}" ainda está em leitura.`, suggestion: 'Aguarde a leitura, consolide novamente e gere o relatório.' });
    if (s.status === 'erro') push({ category: 'informacao_ausente', severity: 'alta', problem: `O documento "${name}" não foi lido: ${s.error || 'erro na leitura'}. As informações dele não estão no relatório.`, suggestion: 'Leia novamente (ou use a leitura avançada) ou remova o documento.' });
    if (s.status === 'lido' && s.patient_check?.ok === false) push({ category: 'requer_confirmacao', severity: 'alta', problem: `O documento "${name}" pode não ser desta criança: ${s.patient_check.notes.join(' ')}`, suggestion: 'Confirme; se não for, remova o documento, consolide e gere novamente.' });
    if (s.status === 'lido' && s.coverage != null && s.coverage < 60) push({ category: 'informacao_ausente', severity: 'média', problem: `A leitura do documento "${name}" aproveitou só ${s.coverage}% do texto.`, suggestion: 'Confira a leitura do documento; leia novamente se faltar conteúdo.' });
  }
  const c = report.consolidation;
  if (sources.some((s) => s.status === 'lido')) {
    if (!c?.at) push({ category: 'informacao_ausente', severity: 'alta', problem: 'As informações dos documentos ainda não foram consolidadas.', suggestion: 'Consolide na etapa "Documentos" e gere o relatório novamente.' });
    else if (c.sources_hash !== sourcesHash(sources)) push({ category: 'informacao_ausente', severity: 'alta', problem: 'Os documentos mudaram depois da última consolidação; o relatório pode não refletir todos eles.', suggestion: 'Consolide novamente e gere o relatório.' });
  }
  for (const pc of report.patient_fill?.conflicts || []) push({ category: 'requer_confirmacao', severity: 'média', problem: `${pc.label}: os documentos trazem valores diferentes (${pc.options.map((o) => o.value).join(' / ')}). O cadastro${pc.current ? ` mantém "${pc.current}"` : ' está em branco'} e a identificação do relatório usa o cadastro.`, suggestion: 'Escolha o valor correto na etapa "Documentos" (Dados da criança encontrados nos documentos) e exporte novamente.' });
  const divs = c?.result?.divergences || [];
  if (divs.length && !String(report.values?.['complemento.esclarecimentos'] || '').trim()) {
    push({ category: 'requer_confirmacao', severity: 'média', problem: `Há ${divs.length} divergência(s) entre documentos sem esclarecimento da terapeuta: ${divs.map((d) => d.description).slice(0, 4).join('; ')}.`, suggestion: 'Esclareça na complementação e gere novamente, ou confira como o texto apresenta esses pontos.' });
  }
  // Números no relatório que não aparecem em nenhum documento nem nos registros (pontuações inventadas, por exemplo).
  const corp = ` ${String(corpus || '').replace(/\s+/g, ' ')} `;
  for (const sec of (report.content?.sections || []).filter((x) => !x.hidden && x.type !== 'identificacao' && x.type !== 'assinatura')) {
    const txt = sec.content || '';
    const scrub = txt.replace(/\b\d{1,2}\s*[/.-]\s*\d{1,2}\s*[/.-]\s*\d{2,4}\b/g, (m) => ' '.repeat(m.length)).replace(/\b\d{1,2}\s*\/\s*\d{4}\b/g, (m) => ' '.repeat(m.length));
    const seen = new Set();
    for (const m of scrub.matchAll(/(?<![\w,.])(\d+(?:[.,]\d+)?)(?![\w])(\s*(?:%|anos?|m[eê]s(?:es)?|semanas?|dias?|sess(?:ão|ões)|minutos?|min|horas?|h|vezes|x|º|ª)?)/gi)) {
      const num = m[1];
      const unit = (m[2] || '').trim().toLowerCase();
      const n = Number(num.replace(',', '.'));
      if (seen.has(num) || (!/[.,]/.test(num) && n < 10) || (n >= 1990 && n <= 2100 && !/[.,]/.test(num)) || (unit && unit !== '%')) continue;
      if (/^\s*$/.test(txt.slice(Math.max(0, m.index - 2), m.index)) && /^\s*[.)]/.test(txt.slice(m.index + num.length))) continue; // numeração
      seen.add(num);
      const alts = [num, num.replace(',', '.'), num.replace('.', ',')];
      if (alts.some((a) => new RegExp(`(?<![\\d,.])${a.replace(/[.]/g, '\\.')}(?![\\d])`).test(corp))) continue;
      const start = Math.max(0, txt.lastIndexOf(' ', Math.max(0, m.index - 30)));
      const excerpt = txt.slice(start, Math.min(txt.length, m.index + num.length + 25)).trim();
      push({ category: 'afirmacao_sem_sustentacao', severity: 'alta', section_key: sec.key, excerpt, problem: `O número "${num}" não aparece em nenhum documento importado nem nos registros da terapeuta.`, suggestion: 'Confirme a origem do valor; se não houver, remova-o.' });
    }
  }
  return issues;
}

// ---------------- criança a partir dos documentos ----------------
// Decide, só com o que está escrito nos documentos (sem IA), se a criança já está cadastrada ou se deve ser cadastrada.
export async function resolvePatientFromDocs(userId, idents) {
  const { matchPatients } = await import('./importIdentify.js');
  const withName = idents.filter((i) => i.local?.childName);
  if (!withName.length) return { error: 'Não encontrei o nome da criança em nenhum dos documentos. Escolha a criança no prontuário e envie os documentos por lá.' };
  const groups = new Map();
  for (const i of withName) {
    const key = normalizeForCompare(i.local.childName).split(' ').filter((t) => !STOP.has(t)).slice(0, 2).join(' ');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  }
  const ordered = [...groups.values()].sort((a, b) => b.length - a.length || Math.max(...b.map((x) => x.local.childName.length)) - Math.max(...a.map((x) => x.local.childName.length)));
  const main = ordered[0];
  const mostCommon = (arr) => { const c = {}; for (const v of arr.filter(Boolean)) c[v] = (c[v] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0]?.[0] || ''; };
  const name = mostCommon(main.map((i) => i.local.childName));
  const birthDate = mostCommon(main.map((i) => i.local.birthDate?.iso));
  const guardians = [];
  for (const i of main) for (const g of i.local.guardians || []) if (!guardians.some((x) => normalizeForCompare(x.name) === normalizeForCompare(g.name))) guardians.push({ name: g.name, relation: g.relation || '', phone: '', email: '' });
  const pick = (k) => main.map((i) => i.local[k]).find(Boolean) || '';
  const warnings = [];
  for (const g of ordered.slice(1)) warnings.push(`${g.map((i) => i.filename).join(', ')}: cita outra criança (${g[0].local.childName}). Confira esse(s) documento(s).`);
  const birthsInMain = [...new Set(main.map((i) => i.local.birthDate?.iso).filter(Boolean))];
  if (birthsInMain.length > 1) warnings.push(`Os documentos trazem datas de nascimento diferentes (${birthsInMain.map(fmt).join(', ')}); foi usada ${fmt(birthDate)}. Confira o cadastro.`);

  const patients = (await q('SELECT * FROM patients WHERE owner_id=$1', [userId])).rows.map((r) => ({ id: r.id, status: r.status, ...open(r.data) }));
  const matches = matchPatients(patients, main.map((i) => i.text).join('\n'), { childName: name, birthDate: birthDate ? { iso: birthDate } : null });
  const top = matches[0];
  const clear = top && (!matches[1] || top.score - matches[1].score >= 25);
  if (top && clear && (top.confidence === 'alta' || (top.confidence === 'média' && (!birthDate || top.birthDate === birthDate)))) {
    if (top.confidence === 'média') warnings.unshift(`Criança associada a ${top.name} (${top.reasons.join(', ')}). Confirme que é a mesma criança.`);
    return { existing: patients.find((p) => p.id === top.id), reasons: top.reasons, warnings };
  }
  if (top && !clear) warnings.unshift(`Há mais de uma criança cadastrada parecida com "${name}" (${matches.slice(0, 3).map((m) => m.name).join(', ')}); foi criado um cadastro novo. Se for uma delas, una os documentos pelo prontuário correto.`);
  else if (top) warnings.unshift(`Existe uma criança cadastrada parecida (${top.name}: ${top.reasons.join(', ')}), mas os dados não bastam para ter certeza; foi criado um cadastro novo. Confira se não é a mesma criança.`);
  const school = pick('school');
  const diagnosis = pick('diagnosis');
  return {
    create: {
      name, birthDate: birthDate || '', sex: pick('sex'), guardians: guardians.slice(0, 6), school, diagnosis,
      diagnosisSource: diagnosis ? 'informado nos documentos importados' : '',
      notes: `Cadastro criado automaticamente em ${new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })} a partir dos documentos: ${main.map((i) => i.filename).join(', ')}. Confira os dados e complete o que faltar.`,
    },
    warnings,
  };
}

// ---------------- dados da criança cruzados entre os documentos ----------------
// Um documento pode trazer em branco o que outro informa. Campos vazios no cadastro são completados com o que os
// documentos dizem (quando todos concordam); valores diferentes viram escolha da terapeuta — nada é sobrescrito.
export const FILL_FIELDS = [
  ['birthDate', 'Data de nascimento'], ['sex', 'Sexo'], ['school', 'Escola'], ['diagnosis', 'Diagnóstico informado'],
  ['startDate', 'Início do acompanhamento'], ['frequency', 'Frequência dos atendimentos'],
];
const DOUBT = /\b(suspeita|hip[óo]tese|investiga|aguardando|a confirmar|a esclarecer|em avalia[çc][ãa]o|prov[áa]vel|poss[íi]vel|\?)/i;
const fillLabel = (k) => FILL_FIELDS.find((f) => f[0] === k)?.[1] || k;
const same = (a, b) => normalizeForCompare(a) === normalizeForCompare(b);

export function computePatientFill(patient, sources, prevFilled = []) {
  const usable = sources.filter((x) => x.status === 'lido' && x.patient_check?.ok !== false && x.local);
  const filled = [];
  const conflicts = [];
  const patch = {};
  for (const [field] of FILL_FIELDS) {
    const cands = [];
    for (const src of usable) {
      const v = (src.local[field] || '').trim();
      if (!v) continue;
      const c = cands.find((x) => same(x.value, v));
      if (c) c.from.push(src.title || src.filename); else cands.push({ value: v, from: [src.title || src.filename] });
    }
    if (!cands.length) continue;
    // Registro provisório ("suspeita de", "aguardando", "a investigar") perde para um registro definitivo de outro documento.
    const firm = cands.filter((c) => !DOUBT.test(c.value));
    const weak = cands.filter((c) => DOUBT.test(c.value));
    const current = (patient[field] || '').trim();
    if (!current || (DOUBT.test(current) && firm.length === 1)) {
      if (cands.length === 1 && !current) { patch[field] = cands[0].value; filled.push({ field, label: fillLabel(field), value: cands[0].value, from: cands[0].from }); }
      else if (firm.length === 1 && (weak.length || DOUBT.test(current))) {
        if (!same(current, firm[0].value)) {
          patch[field] = firm[0].value;
          const cleared = [...weak.map((w) => `"${w.value}" (${w.from.join(', ')})`), ...(DOUBT.test(current) ? [`"${current}" (cadastro)`] : [])];
          filled.push({ field, label: fillLabel(field), value: firm[0].value, from: firm[0].from, clarifies: cleared.join('; ') });
        }
      } else if (!current) conflicts.push({ field, label: fillLabel(field), current: '', options: cands });
    } else {
      const other = cands.filter((c) => !same(c.value, current) && !DOUBT.test(c.value));
      const auto = prevFilled.find((f) => f.field === field && same(f.value, current));
      if (other.length) conflicts.push({ field, label: fillLabel(field), current, options: [{ value: current, from: auto ? [...auto.from, 'cadastro atual'] : ['cadastro atual'] }, ...other] });
    }
  }
  // Responsáveis: acrescenta os que faltam e completa relação/telefone dos que já existem.
  const guardians = (patient.guardians || []).map((g) => ({ ...g }));
  let gChanged = false;
  for (const src of usable) {
    for (const g of src.local.guardians || []) {
      const ex = guardians.find((x) => same(x.name, g.name));
      if (!ex) {
        if (guardians.length < 6) { guardians.push({ name: g.name, relation: g.relation || '', phone: g.phone || '', email: '' }); gChanged = true; filled.push({ field: 'guardians', label: 'Responsável', value: `${g.name}${g.relation ? ` (${g.relation})` : ''}`, from: [src.title || src.filename] }); }
      } else {
        if (!ex.relation && g.relation) { ex.relation = g.relation; gChanged = true; filled.push({ field: 'guardians', label: `Relação de ${ex.name}`, value: g.relation, from: [src.title || src.filename] }); }
        if (!ex.phone && g.phone) { ex.phone = g.phone; gChanged = true; filled.push({ field: 'guardians', label: `Telefone de ${ex.name}`, value: g.phone, from: [src.title || src.filename] }); }
      }
    }
  }
  if (gChanged) patch.guardians = guardians;
  if (patch.diagnosis && !patient.diagnosisSource) patch.diagnosisSource = 'informado nos documentos importados';
  return { patch, filled, conflicts };
}

export async function refreshPatientFill(userId, reportId) {
  const report = await getReport(userId, reportId);
  const sources = await loadSources(userId, reportId, { full: true });
  await tx(async (c) => {
    const prow = (await c.query('SELECT data FROM patients WHERE id=$1 AND owner_id=$2 FOR UPDATE', [report.patient_id, userId])).rows[0];
    if (!prow) return;
    const patient = open(prow.data);
    const prevFill = open((await c.query('SELECT data FROM reports WHERE id=$1 AND owner_id=$2', [reportId, userId])).rows[0].data).patient_fill;
    const { patch, filled, conflicts } = computePatientFill(patient, sources, prevFill?.filled || []);
    if (Object.keys(patch).length) {
      await c.query('UPDATE patients SET data=$3, version=version+1, updated_at=now() WHERE id=$1 AND owner_id=$2', [report.patient_id, userId, seal({ ...patient, ...patch })]);
    }
    const rrow = (await c.query('SELECT data FROM reports WHERE id=$1 AND owner_id=$2 FOR UPDATE', [reportId, userId])).rows[0];
    const data = open(rrow.data);
    const prev = data.patient_fill || { filled: [], dismissed: [] };
    const dismissed = prev.dismissed || [];
    data.patient_fill = {
      filled: [...(prev.filled || []), ...filled],
      conflicts: conflicts.filter((x) => !dismissed.includes(`${x.field}:${x.options.map((o) => normalizeForCompare(o.value)).sort().join('|')}`)),
      dismissed, at: new Date().toISOString(),
    };
    await c.query('UPDATE reports SET data=$3, version=version+1, updated_at=now() WHERE id=$1 AND owner_id=$2', [reportId, userId, seal(data)]);
  });
  if (sources.length) await audit({ user: { id: userId } }, 'patient.autofill', 'patient', report.patient_id, { report: reportId });
}

export async function resolvePatientFillConflict(userId, reportId, field, value, dismiss) {
  const report = await getReport(userId, reportId);
  await tx(async (c) => {
    const rrow = (await c.query('SELECT data FROM reports WHERE id=$1 AND owner_id=$2 FOR UPDATE', [reportId, userId])).rows[0];
    const data = open(rrow.data);
    const pf = data.patient_fill || { filled: [], conflicts: [], dismissed: [] };
    const conflict = (pf.conflicts || []).find((x) => x.field === field);
    if (!conflict) return;
    if (!dismiss) {
      if (!conflict.options.some((o) => o.value === value)) throw new AppError(400, 'Valor inválido.');
      const prow = (await c.query('SELECT data FROM patients WHERE id=$1 AND owner_id=$2 FOR UPDATE', [report.patient_id, userId])).rows[0];
      const patient = open(prow.data);
      patient[field] = value;
      if (field === 'diagnosis' && !patient.diagnosisSource) patient.diagnosisSource = 'informado nos documentos importados';
      await c.query('UPDATE patients SET data=$3, version=version+1, updated_at=now() WHERE id=$1 AND owner_id=$2', [report.patient_id, userId, seal(patient)]);
      pf.filled = [...(pf.filled || []), { field, label: conflict.label, value, from: conflict.options.find((o) => o.value === value).from, chosen: true }];
    }
    pf.dismissed = [...(pf.dismissed || []), `${field}:${conflict.options.map((o) => normalizeForCompare(o.value)).sort().join('|')}`];
    pf.conflicts = pf.conflicts.filter((x) => x.field !== field);
    data.patient_fill = pf;
    await c.query('UPDATE reports SET data=$3, version=version+1, updated_at=now() WHERE id=$1 AND owner_id=$2', [reportId, userId, seal(data)]);
  });
}
