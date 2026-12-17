// Verificações determinísticas (sem IA) executadas na revisão e antes da aprovação.
import { BANNED_PHRASES } from '../ai/knowledge.js';
import { STEPS, stepProgress, groupState } from '../../shared/schema.js';

const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim();

export function deterministicChecks({ report, template }) {
  const issues = [];
  const sections = report.content?.sections || [];
  const push = (i) => issues.push({ origin: 'sistema', severity: 'média', replacement: '', excerpt: '', ...i });

  const v = report.values || {};
  if (v['periodo.inicio'] && v['periodo.fim'] && v['periodo.fim'] < v['periodo.inicio']) {
    push({ category: 'contradicao', severity: 'alta', section_key: '', excerpt: '', problem: `O fim do período avaliado (${v['periodo.fim'].split('-').reverse().join('/')}) está antes do início (${v['periodo.inicio'].split('-').reverse().join('/')}).`, suggestion: 'Corrija as datas na etapa Período do preenchimento.' });
  }
  if (!sections.length) {
    push({ category: 'informacao_ausente', severity: 'alta', section_key: '', problem: 'O documento ainda não foi gerado ou está vazio.', suggestion: 'Gere o relatório antes de revisar.' });
    return issues;
  }
  const tplSecs = template?.structure?.sections?.filter((s) => s.type !== 'assinatura') || [];
  for (const ts of tplSecs) {
    const s = sections.find((x) => x.key === ts.key);
    if (!s || s.hidden) {
      if (ts.required) push({ category: 'desvio_do_modelo', severity: 'alta', section_key: ts.key, problem: `A seção obrigatória "${ts.title}" do modelo não está no documento.`, suggestion: 'Restaure a seção ou gere-a novamente.' });
    } else if (!s.content?.trim() && ts.required) {
      push({ category: 'informacao_ausente', severity: 'alta', section_key: ts.key, problem: `A seção obrigatória "${ts.title}" está vazia.`, suggestion: 'Preencha ou gere novamente esta seção.' });
    }
  }
  const seen = new Map();
  for (const s of sections) {
    if (s.hidden) continue;
    const text = s.content || '';
    const low = text.toLowerCase();
    for (const ph of BANNED_PHRASES) {
      const idx = low.indexOf(ph);
      if (idx >= 0) {
        const excerpt = text.slice(idx, idx + ph.length);
        push({ category: 'gramatica', severity: 'baixa', section_key: s.key, excerpt, problem: `Expressão típica de texto genérico: "${excerpt}".`, suggestion: 'Reescreva o trecho de forma direta.' });
      }
    }
    if (/\[(CRIANÇA|RESPONSÁVEL \d+|ESCOLA|NOME)\]|@@/.test(text)) {
      push({ category: 'requer_confirmacao', severity: 'alta', section_key: s.key, excerpt: (text.match(/\[(CRIANÇA|RESPONSÁVEL \d+|ESCOLA|NOME)\]|@@/) || [''])[0], problem: 'Há marcador técnico não substituído no texto.', suggestion: 'Substitua pelo nome ou referência correta.' });
    }
    if (/—\s*$/m.test(text) && s.type === 'identificacao') {
      push({ category: 'informacao_ausente', severity: 'média', section_key: s.key, problem: 'Há campos de identificação sem dado ("—").', suggestion: 'Complete o cadastro da criança ou edite a seção.' });
    }
    const additionally = (low.match(/\balém disso\b/g) || []).length;
    if (additionally > 2) push({ category: 'repeticao', severity: 'baixa', section_key: s.key, problem: `"Além disso" aparece ${additionally} vezes nesta seção.`, suggestion: 'Varie os conectivos ou reorganize os parágrafos.' });
    for (const sent of text.split(/(?<=[.!?])\s+/)) {
      const n = norm(sent);
      if (n.length < 50) continue;
      if (seen.has(n) && seen.get(n) !== s.key) {
        push({ category: 'repeticao', severity: 'média', section_key: s.key, excerpt: sent.trim(), problem: 'Frase repetida em outra seção do documento.', suggestion: 'Mantenha a informação em apenas uma seção.' });
      } else seen.set(n, s.key);
    }
  }
  return issues;
}

// Campos importantes sem preenchimento, por etapa (lacunas objetivas).
export function missingImportant(values, steps) {
  const out = [];
  for (const sk of steps) {
    const step = STEPS[sk];
    if (!step) continue;
    const prog = stepProgress(sk, values);
    if (prog.total && prog.done < prog.total) {
      for (const g of step.groups) {
        const st = groupState(g, values);
        for (const f of g.fields) {
          if (!f.important) continue;
          if (f.showIf && st === 'not_evaluated') continue;
          if (f.showIf === 'altered' && st !== 'altered') continue;
          const v = values[f.key];
          if (v == null || v === '' || (Array.isArray(v) && !v.length)) out.push({ step: sk, field_key: f.key, label: `${g.label} › ${f.label}` });
        }
      }
    }
    if (sk === 'sensorial') {
      const notEval = step.groups.filter((g) => groupState(g, values) === 'not_evaluated').map((g) => g.label);
      if (notEval.length) out.push({ step: sk, field_key: '', label: `Sistemas marcados como não avaliados: ${notEval.join(', ')}`, info: true });
    }
  }
  return out;
}
