// Respostas dos questionários (família e escola) como fonte de informação do relatório final.
// São relato de quem respondeu: entram identificadas como tal, sem dados de identificação e pseudonimizadas.
import { q } from '../../db/pool.js';
import { open } from '../../lib/crypto.js';
import { loadVersion } from './library.js';
import { mapResponse, effectiveAnswers, displayAnswer, answerable } from './output.js';

const fmt = (d) => (d ? new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : '');

// Último envio concluído de cada documento para a criança (respostas com as correções da terapeuta).
export async function loadQuestionnaires(userId, patientId, { until = null } = {}) {
  const rows = (await q(`SELECT r.*, rq.data rqdata FROM form_responses r JOIN form_requests rq ON rq.id=r.request_id
     WHERE r.owner_id=$1 AND rq.patient_id=$2 AND r.status='concluido' ${until ? 'AND r.submitted_at <= $3' : ''} ORDER BY r.submitted_at DESC`, until ? [userId, patientId, until] : [userId, patientId])).rows;
  const seen = new Set();
  const out = [];
  for (const row of rows) {
    const v = await loadVersion(userId, row.version_id);
    if (!v || seen.has(v.template_id)) continue;
    seen.add(v.template_id);
    const { rqdata, ...rest } = row;
    const resp = mapResponse(rest);
    const rq = open(rqdata);
    const answers = effectiveAnswers(resp);
    const items = [];
    let section = '';
    for (const b of v.blocks || []) {
      if (b.type === 'secao') { section = b.text; continue; }
      if (!answerable(b) || b.audience === 'identificacao') continue;
      const a = displayAnswer(b, answers[b.id]);
      if (!a) continue;
      items.push({ section, number: b.number, text: b.text, answer: a, corrected: !!resp.edits?.[b.id] });
    }
    out.push({ response_id: resp.id, name: v.template?.name || 'Questionário', recipient: rq.recipient || 'familia', relation: rq.respondent?.relation || '', submitted_at: resp.submitted_at, total: (v.blocks || []).filter((b) => answerable(b) && b.audience !== 'identificacao').length, items });
  }
  return out;
}

export function questionnairesBlock(list, pseudo) {
  if (!list?.length) return '';
  const lines = ['\n# Questionários respondidos pela família e pela escola',
    'ATENÇÃO: é RELATO de quem respondeu (mãe/responsável ou professor/a), não avaliação clínica. Use como fonte de informação sobre o cotidiano: atribua sempre a quem relatou ("segundo relato da mãe…", "a escola refere…"); não transforme relato em conclusão clínica, diagnóstico ou escore; não calcule pontuações; não transcreva item a item — sintetize o que for relevante para a seção; cruze com as observações e avaliações da terapeuta e aponte divergências como ponto a verificar.'];
  for (const f of list) {
    const who = f.recipient === 'escola' ? `escola${f.relation ? ` (${f.relation})` : ''}` : `${f.relation || 'responsável'}`;
    lines.push(`\n## ${f.name} — respondido por: ${who}, em ${fmt(f.submitted_at)} (${f.items.length} de ${f.total} itens respondidos)`);
    let sec = null;
    for (const it of f.items) {
      if (it.section !== sec) { sec = it.section; if (sec) lines.push(`### ${sec}`); }
      lines.push(`- ${it.number ? `${it.number}. ` : ''}${it.text.replace(/\s+/g, ' ')} → ${pseudo.encode(it.answer)}${it.corrected ? ' (resposta corrigida pela terapeuta)' : ''}`);
    }
  }
  return lines.join('\n');
}
