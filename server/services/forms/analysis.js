// Validação das respostas dos responsáveis: checagens locais + IA. Nunca altera respostas — só sinaliza.
import { q } from '../../db/pool.js';
import { seal } from '../../lib/crypto.js';
import { getPatient } from '../repo.js';
import { getSettings } from '../settings.js';
import { aiInfo } from '../../ai/provider.js';
import { makePseudo } from '../../ai/pseudonymize.js';
import * as ai from '../../ai/tasks.js';
import { loadVersion } from './library.js';
import { loadResponseFull, answerable, displayAnswer } from './output.js';

const empty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);

export function localChecks(version, answers) {
  const issues = [];
  for (const b of version.blocks || []) {
    if (!answerable(b)) continue;
    const v = answers[b.id];
    if (empty(v)) { issues.push({ question_id: b.id, category: 'incompleta', severity: b.required ? 'alta' : 'baixa', problem: 'Pergunta sem resposta.', suggestion_for_therapist: '', question_for_family: '', source: 'sistema' }); continue; }
    if (b.answer_type === 'data') {
      const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const d = m ? new Date(`${v}T12:00:00`) : null;
      if (!m || isNaN(d) || d.getUTCDate() !== Number(m[3])) issues.push({ question_id: b.id, category: 'erro_preenchimento', severity: 'média', problem: `Data inválida: "${v}".`, suggestion_for_therapist: '', question_for_family: 'Pode confirmar esta data?', source: 'sistema' });
      else if (d > new Date(Date.now() + 86400000) && !/avalia|preench/i.test(b.text)) issues.push({ question_id: b.id, category: 'erro_preenchimento', severity: 'média', problem: `Data no futuro: ${displayAnswer(b, v)}.`, suggestion_for_therapist: '', question_for_family: 'Pode confirmar esta data?', source: 'sistema' });
    }
    if (b.answer_type === 'numero' && !/^-?\d+([.,]\d+)?$/.test(String(v).trim())) issues.push({ question_id: b.id, category: 'erro_preenchimento', severity: 'baixa', problem: `Esperava-se um número e foi informado "${v}".`, suggestion_for_therapist: '', question_for_family: '', source: 'sistema' });
    if (b.options?.length && !Array.isArray(v) && typeof v === 'string' && !b.options.some((o) => o.value === v)) issues.push({ question_id: b.id, category: 'erro_preenchimento', severity: 'alta', problem: 'A alternativa marcada não existe no documento.', suggestion_for_therapist: '', question_for_family: '', source: 'sistema' });
  }
  return issues;
}

export async function analyzeResponse(userId, responseId) {
  const r = await loadResponseFull(userId, responseId);
  const v = await loadVersion(userId, r.version_id);
  const patient = await getPatient(userId, r.patient_id);
  const answers = r.answers || {};
  const issues = localChecks(v, answers);
  let summary = '';
  let aiError = null;
  const settings = await getSettings(userId);
  const answeredCount = (v.blocks || []).filter((b) => answerable(b) && !empty(answers[b.id])).length;
  if (answeredCount && settings.ai.enabled && aiInfo().configured && (!settings.ai.requireConsent || patient.consentAi?.granted)) {
    try {
      const pseudo = makePseudo(patient, settings);
      const text = (v.blocks || []).filter(answerable).map((b) => `[${b.id}] ${b.number ? `${b.number}. ` : ''}${b.text}\nResposta: ${displayAnswer(b, answers[b.id]) || '(sem resposta)'}`).join('\n\n');
      const out = await ai.validateFormAnswers({ userId, formsText: pseudo.encode(`# ${v.template?.name}\n\n${text}`) });
      const ids = new Set((v.blocks || []).map((b) => b.id));
      for (const i of out.issues || []) if (ids.has(i.question_id)) issues.push({ ...i, problem: pseudo.decode(i.problem), suggestion_for_therapist: pseudo.decode(i.suggestion_for_therapist), question_for_family: pseudo.decode(i.question_for_family), source: 'ia' });
      summary = pseudo.decode(out.summary || '');
    } catch (e) { aiError = e.message; }
  } else if (answeredCount) aiError = 'Análise por IA não executada (IA desativada ou sem consentimento para esta criança).';
  const analysis = { at: new Date().toISOString(), issues, summary, aiError };
  const { id, owner_id, request_id, version_id, status, answers: _a, submitted_at, created_at, updated_at, patient_id, request, ...rest } = r;
  await q('UPDATE form_responses SET data=$3, updated_at=now() WHERE id=$1 AND owner_id=$2', [r.id, userId, seal({ ...rest, analysis })]);
  return analysis;
}
