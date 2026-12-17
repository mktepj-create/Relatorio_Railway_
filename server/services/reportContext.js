// Reúne tudo o que a IA precisa saber sobre um relatório (sempre do próprio profissional).
import { q } from '../db/pool.js';
import { open } from '../lib/crypto.js';
import { getPatient, getTemplate, getReport } from './repo.js';
import { getSettings } from './settings.js';
import { ageAt, assessmentToText, kindLabel } from '../../shared/schema.js';
import { makePseudo } from '../ai/pseudonymize.js';
import { loadSources, consolidationBlock } from './consolidation.js';
import { loadQuestionnaires, questionnairesBlock } from './forms/reportInput.js';

export async function loadAttendances(userId, patientId, from, to) {
  const params = [patientId, userId];
  let where = 'patient_id=$1 AND owner_id=$2';
  if (from) { params.push(from); where += ` AND session_date >= $${params.length}`; }
  if (to) { params.push(to); where += ` AND session_date <= $${params.length}`; }
  const rows = (await q(`SELECT id, session_date, data FROM attendances WHERE ${where} ORDER BY session_date`, params)).rows;
  return rows.map((r) => {
    const d = open(r.data);
    const parts = [d.activities && `atividades: ${d.activities}`, d.observations && `observações: ${d.observations}`,
      d.achievements && `conquistas: ${d.achievements}`, d.difficulties && `dificuldades: ${d.difficulties}`,
      d.goalProgress?.length && `objetivos trabalhados: ${d.goalProgress.map((g) => `${g.text} (${g.progress})`).join('; ')}`].filter(Boolean);
    return { id: r.id, session_date: r.session_date, ...d, summary: parts.join(' | ') };
  });
}

export async function loadGoals(userId, patientId, { includeSuggested = false } = {}) {
  const rows = (await q(`SELECT * FROM goals WHERE patient_id=$1 AND owner_id=$2 ${includeSuggested ? '' : "AND status<>'sugerido'"} ORDER BY term, created_at`, [patientId, userId])).rows;
  return rows.map((r) => ({ id: r.id, term: r.term, status: r.status, created_at: r.created_at, updated_at: r.updated_at, version: r.version, source_report_id: r.source_report_id, ...open(r.data) }));
}

const fmt = (d) => (d ? d.split('-').reverse().join('/') : '');

// Seções de identificação (dados cadastrais) nunca são enviadas à IA: são montadas pelo sistema.
export const aiSections = (sections) => (sections || []).filter((s) => s.type !== 'identificacao' && !s.hidden);

export async function buildContext(userId, report) {
  const patient = await getPatient(userId, report.patient_id);
  const settings = await getSettings(userId);
  const template = report.template_id ? await getTemplate(userId, report.template_id).catch(() => null) : null;
  const values = report.values || {};
  const steps = report.steps || [];
  let attendances = [];
  if (steps.includes('periodo')) {
    const all = await loadAttendances(userId, patient.id, values['periodo.inicio'] || null, values['periodo.fim'] || null);
    const chosen = values['periodo.sessoes'];
    attendances = Array.isArray(chosen) && chosen.length ? all.filter((a) => chosen.includes(a.id)) : all;
  }
  const goals = await loadGoals(userId, patient.id);
  let reference = null;
  if (report.reference_report_id) reference = await getReport(userId, report.reference_report_id).catch(() => null);
  const pseudo = makePseudo(patient, settings);
  const age = ageAt(patient.birthDate, report.assessment_date || new Date());
  const sources = report.consolidation ? (await loadSources(userId, report.id, { full: true })).filter((x) => x.status === 'lido') : null;
  const questionnaires = await loadQuestionnaires(userId, patient.id).catch(() => []);
  return { patient, settings, template, values, steps, attendances, goals, reference, pseudo, age, sources, questionnaires };
}

// Bloco de contexto clínico (pseudonimizado) enviado à IA.
export function clinicalBlock(ctx, report, { includeAnalysis = true, includeReference = true } = {}) {
  const { patient, pseudo, age, values, steps, attendances, goals, reference } = ctx;
  const lines = [];
  lines.push(`Tipo de documento: ${kindLabel(report.kind)}`);
  if (report.assessment_date) lines.push(`Data da avaliação/documento: ${fmt(report.assessment_date)}`);
  lines.push(`Criança: [CRIANÇA]${age ? `, ${age.text} na data do documento` : ', idade não informada'}${patient.sex ? `, sexo: ${patient.sex}` : ''}`);
  if (patient.diagnosis) lines.push(`Diagnóstico informado: ${pseudo.encode(patient.diagnosis)}${patient.diagnosisSource ? ` (fonte: ${pseudo.encode(patient.diagnosisSource)})` : ''}`);
  else lines.push('Diagnóstico informado: nenhum registrado');
  if (patient.startDate) lines.push(`Início do acompanhamento em TO: ${fmt(patient.startDate)}`);
  if (patient.frequency) lines.push(`Frequência dos atendimentos: ${patient.frequency}`);
  if (patient.guardians?.length) lines.push(`Responsáveis: ${patient.guardians.map((g, i) => `[RESPONSÁVEL ${i + 1}] (${g.relation || 'relação não informada'})`).join(', ')}`);

  const consolidated = !!report.consolidation;
  const ownSteps = consolidated ? steps.filter((s) => s !== 'complemento') : steps;
  if (ownSteps.length) {
    const text = assessmentToText(pseudo.encodeDeep(values), ownSteps, { attendances: attendances.map((a) => ({ ...a, summary: pseudo.encode(a.summary) })) });
    lines.push(consolidated ? '\n# Registros da terapeuta no formulário desta avaliação' : '\n# Registros desta avaliação');
    lines.push(text);
  }
  if (consolidated) {
    lines.push(consolidationBlock(ctx.sources || [], report.consolidation));
    const comp = steps.includes('complemento') ? assessmentToText(pseudo.encodeDeep(values), ['complemento'], {}) : '';
    lines.push('\n# Complementação da terapeuta (informações ATUAIS fornecidas pela terapeuta agora; NÃO constam dos documentos importados — nunca atribua a um documento)');
    lines.push(comp.trim() ? comp : '(a terapeuta não acrescentou complementação)');
  }

  if (ctx.questionnaires?.length) lines.push(questionnairesBlock(ctx.questionnaires, pseudo));

  const activeGoals = goals.filter((g) => ['ativo', 'parcial', 'atingido'].includes(g.status));
  if (activeGoals.length && !steps.includes('objetivos')) {
    lines.push('\n# Objetivos terapêuticos aprovados (plano atual)');
    for (const g of activeGoals) lines.push(`- [${g.term} prazo | ${g.status}] ${pseudo.encode(g.text)}${g.measure ? ` — critério: ${pseudo.encode(g.measure)}` : ''}`);
  }

  if (includeAnalysis && report.analysis?.result) {
    const a = report.analysis.result;
    lines.push('\n# Análise clínica preliminar (apoio ao raciocínio — hipóteses NÃO confirmadas não podem ser afirmadas como fato)');
    for (const f of a.findings || []) lines.push(`- Achado (${f.domain}; ${f.basis}): ${f.finding}`);
    for (const r of a.relations || []) {
      const confirmed = report.analysis.confirmed?.includes(r.id);
      lines.push(`- Relação ${confirmed ? 'CONFIRMADA PELA TERAPEUTA' : 'HIPÓTESE NÃO CONFIRMADA'}: ${r.sensory_aspect} → ${r.occupational_impact}`);
    }
    for (const l of a.limitations || []) lines.push(`- Limitação: ${l}`);
  }
  if (report.analysis?.answers?.length) {
    lines.push('\n# Respostas da terapeuta a perguntas complementares');
    for (const ans of report.analysis.answers) lines.push(`- Pergunta: ${ans.question}\n  Resposta da terapeuta: ${pseudo.encode(ans.answer)}`);
  }

  if (includeReference && reference?.content?.sections?.length) {
    lines.push(`\n# Documento anterior de referência (${kindLabel(reference.kind)} de ${fmt(reference.assessment_date) || 'data não informada'}) — use APENAS para contextualizar e comparar; nada daqui é achado atual sem confirmação nos registros desta avaliação`);
    for (const s of aiSections(reference.content.sections)) if (s.content) lines.push(`## ${s.title}\n${pseudo.encode(s.content)}`);
  }
  return `<dados_clinicos>\n${lines.join('\n')}\n</dados_clinicos>`;
}
