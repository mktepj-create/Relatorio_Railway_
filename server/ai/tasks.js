// Tarefas de IA: cada uma define instrução, formato de saída (JSON Schema) e pós-processamento.
import { getProvider } from './provider.js';
import { CORE_SYSTEM } from './knowledge.js';
import { fieldCatalog, SOURCES, REPORT_KINDS, kindLabel } from '../../shared/schema.js';

// ---------- utilidades de schema (saída estruturada exige objetos fechados) ----------
const S = {
  str: { type: 'string' },
  int: { type: 'integer' },
  bool: { type: 'boolean' },
  arr: (items) => ({ type: 'array', items }),
  en: (values) => ({ type: 'string', enum: values }),
  obj: (props) => ({ type: 'object', properties: props, required: Object.keys(props), additionalProperties: false }),
};

const STEP_SOURCES = ['cadastro', 'contexto', 'sensorial', 'motor', 'participacao', 'instrumentos', 'observacoes', 'periodo', 'objetivos', 'evolucao', 'analise', 'plano_terapeutico', 'atendimentos', 'documento_anterior'];

// ======================================================================
// 1. Análise de modelo de relatório
// ======================================================================
const TEMPLATE_SCHEMA = S.obj({
  document_title: S.str,
  kind_guess: S.en(REPORT_KINDS.map((k) => k.v)),
  sections: S.arr(S.obj({
    key: S.str, title: S.str, level: S.int,
    type: S.en(['identificacao', 'texto', 'objetivos', 'assinatura']),
    required: S.bool, purpose: S.str, expected_content: S.str,
    depth: S.en(['breve', 'moderada', 'detalhada']),
    data_sources: S.arr(S.en(STEP_SOURCES)),
    identification_fields: S.arr(S.str),
    example_excerpt: S.str,
  })),
  style: S.obj({
    person: S.str, verb_tense: S.str, tone: S.str, paragraphing: S.str,
    vocabulary: S.arr(S.str), typical_constructions: S.arr(S.str), formatting_notes: S.str,
  }),
  closing: S.obj({ signature_lines: S.arr(S.str), date_line_example: S.str }),
  observations: S.str,
});

export async function analyzeTemplate({ userId, annotatedText, sourceType, kindHint }) {
  const ai = await getProvider();
  const prompt = `Analise integralmente o modelo de relatório abaixo, usado pela terapeuta na prática profissional. Ele será a referência obrigatória dos próximos documentos, então descreva a estrutura com fidelidade, sem criar seções que não existam.

Cada linha do documento vem precedida de marcações de formatação entre colchetes (estilo, negrito, tamanho, alinhamento, tabela). Use-as para reconhecer títulos e subtítulos.

Instruções:
- "sections": todas as seções na ordem em que aparecem. "title" deve reproduzir EXATAMENTE o texto do título no documento (mesmas maiúsculas, numeração e pontuação), pois será usado para localizar a formatação original. "key" é um identificador curto sem acentos (ex.: "historico", "avaliacao_sensorial").
- "level": 1 para títulos principais, 2 para subtítulos.
- "type": "identificacao" para blocos de dados cadastrais (nome, idade, responsáveis etc.); "objetivos" para objetivos/plano terapêutico; "assinatura" para fechamento com assinatura; "texto" para as demais.
- "identification_fields": só para seções de identificação — os rótulos exatamente como aparecem (ex.: "Nome", "Data de nascimento").
- "purpose", "expected_content" e "depth": descreva o que a seção comunica, que tipo de conteúdo e com que profundidade a terapeuta costuma escrever.
- "data_sources": de quais partes do registro clínico a seção depende.
- "required": true se a seção parece estrutural no modelo; false se for claramente opcional/condicional.
- "example_excerpt": um trecho curto (até 400 caracteres) representativo da escrita da seção, substituindo nomes próprios por [CRIANÇA] ou [NOME]. Vazio para seções sem texto corrido.
- "style": perfil de escrita (pessoa gramatical, tempos verbais, tom, como os parágrafos são organizados, vocabulário técnico recorrente e construções típicas).
- "closing": linhas de assinatura e exemplo de linha de local/data, se houver.
- Tipo de documento indicado pela terapeuta: ${kindHint ? kindLabel(kindHint) : 'não informado'}. Arquivo de origem: ${sourceType.toUpperCase()}.

<modelo>
${annotatedText.slice(0, 120000)}
</modelo>`;
  return ai.json({ task: 'template.analyze', userId, tier: 'writer', system: CORE_SYSTEM, schema: TEMPLATE_SCHEMA, maxTokens: 64000,
    messages: [{ role: 'user', content: prompt }] });
}

// ======================================================================
// 2. Conversa com a IA para preencher o formulário
// ======================================================================
const SOURCE_CODES = [...SOURCES.map((s) => s.v), 'nao_informado'];
const CHAT_SCHEMA = S.obj({
  reply: S.str,
  domains: S.arr(S.str),
  proposals: S.arr(S.obj({
    field_key: S.str,
    mode: S.en(['append', 'replace', 'add_options']),
    text: S.str,
    options: S.arr(S.str),
    source: S.en(SOURCE_CODES),
    rationale: S.str,
  })),
  questions: S.arr(S.str),
});

export async function chat({ userId, prefs, block, steps, history, message, pseudo }) {
  const ai = await getProvider();
  const catalog = fieldCatalog(steps);
  const instructions = `Você está conversando com a terapeuta durante o preenchimento de um documento. Ela descreve observações em linguagem livre; sua tarefa é:
1. Compreender a informação.
2. Identificar os domínios relacionados ("domains").
3. Propor o registro nos campos do formulário ("proposals"), usando somente chaves do catálogo abaixo. Para campos de texto use mode "append" (acrescentar) ou "replace" e escreva em "text" uma descrição técnica preliminar fiel ao que foi dito, sem acrescentar nada. Para campos de seleção (chips/select/sources) use mode "add_options" e liste em "options" apenas opções existentes no catálogo (para chips com opções próprias, pode usar um texto curto novo). Para "select", informe uma única opção.
4. Indicar a fonte de cada informação ("source"): "obs" se a terapeuta observou, "resp" se é relato dos responsáveis, "escola", "prof" ou "instr"; use "nao_informado" se não estiver claro — e então pergunte.
5. Fazer perguntas complementares objetivas quando faltar algo importante (frequência, intensidade, contexto, fonte, impacto funcional).
6. Em "reply", responder de forma breve e técnica: o que você entendeu, como sugere registrar e quais hipóteses (sempre como hipóteses) merecem atenção. Nada é registrado sem a confirmação da terapeuta — deixe isso implícito, sem repetir avisos.
Nunca proponha registrar algo que ela não disse. Não proponha atualizar o campo de situação de um sistema para "Alterações observadas" sem que ela tenha descrito alteração.

Catálogo de campos (chave | rótulo | tipo | opções):
${catalog.map((f) => `${f.key} | ${f.label} | ${f.type}${f.options ? ` | ${f.options.join(' / ')}` : ''}`).join('\n')}`;
  const msgs = [];
  for (const h of history.slice(-12)) msgs.push({ role: h.role, content: h.role === 'user' ? pseudo.encode(h.text) : (h.raw || pseudo.encode(h.text)) });
  msgs.push({ role: 'user', content: `${block}\n\nMensagem da terapeuta:\n${pseudo.encode(message)}` });
  // Garante alternância começando por "user".
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  const merged = [];
  for (const m of msgs) {
    if (merged.length && merged[merged.length - 1].role === m.role) merged[merged.length - 1].content += `\n\n${m.content}`;
    else merged.push({ ...m });
  }
  const out = await ai.json({ task: 'chat', userId, tier: 'fast', system: [CORE_SYSTEM, prefs, instructions], schema: CHAT_SCHEMA, maxTokens: 16000, messages: merged });
  // Validação: só chaves e opções existentes.
  const byKey = Object.fromEntries(catalog.map((f) => [f.key, f]));
  out.proposals = (out.proposals || []).filter((p) => byKey[p.field_key]).map((p) => {
    const f = byKey[p.field_key];
    const fieldDef = f;
    if (['chips', 'select', 'sources'].includes(f.type)) {
      const allowed = new Set(f.options || []);
      let opts = (p.options || []).filter((o) => allowed.has(o) || (f.type === 'chips' && o.length <= 80));
      if (f.type === 'select') opts = opts.filter((o) => allowed.has(o)).slice(0, 1);
      return { ...p, mode: 'add_options', options: opts, text: '', label: fieldDef.label, type: f.type };
    }
    return { ...p, options: [], label: fieldDef.label, type: f.type };
  }).filter((p) => (p.type === 'text' || p.type === 'line' ? p.text.trim() : p.options.length));
  const rawReply = out.reply;
  return { ...pseudo.decodeDeep(out), raw_reply: rawReply };
}

// ======================================================================
// 3. Motor de inteligência clínica
// ======================================================================
const ANALYSIS_SCHEMA = S.obj({
  summary: S.str,
  findings: S.arr(S.obj({ domain: S.str, finding: S.str, basis: S.en(['observação direta', 'relato', 'instrumento', 'fontes combinadas']), evidence: S.arr(S.str) })),
  relations: S.arr(S.obj({ id: S.str, sensory_aspect: S.str, occupational_impact: S.str, rationale: S.str, support: S.en(['sustentada pelos dados', 'hipótese a confirmar']) })),
  contradictions: S.arr(S.obj({ description: S.str, fields: S.arr(S.str), suggestion: S.str })),
  missing: S.arr(S.obj({ field_key: S.str, label: S.str, importance: S.en(['alta', 'média', 'baixa']), why: S.str })),
  questions: S.arr(S.obj({ id: S.str, question: S.str, target_field: S.str, reason: S.str })),
  limitations: S.arr(S.str),
  further_investigation: S.arr(S.str),
});

export async function analyze({ userId, prefs, block, steps, pseudo }) {
  const ai = await getProvider();
  const catalog = fieldCatalog(steps);
  const prompt = `${block}

Analise todos os registros acima como apoio ao raciocínio clínico da terapeuta:
1. "findings": organize os achados por domínio, indicando a base (observação direta, relato, instrumento ou fontes combinadas) e citando em "evidence" os registros que sustentam cada achado.
2. "relations": relações possíveis entre processamento sensorial e desempenho ocupacional. Marque "sustentada pelos dados" apenas quando houver registro direto do impacto; caso contrário, "hipótese a confirmar". Use ids curtos (r1, r2...).
3. "contradictions": informações contraditórias entre campos ou fontes.
4. "missing": campos importantes vazios ou insuficientes para o tipo de documento, usando as chaves do catálogo quando possível.
5. "questions": perguntas complementares objetivas que a terapeuta pode responder rapidamente (ids q1, q2...; "target_field" com a chave do catálogo mais adequada para registrar a resposta).
6. "limitations": limitações da avaliação (sistemas não avaliados, fontes únicas, ausência de instrumentos, poucas sessões etc.).
7. "further_investigation": pontos que merecem investigação adicional.
8. "summary": síntese curta e técnica do quadro, sem conclusões que os dados não sustentem.
Não invente dados, não calcule escores e não sugira diagnósticos.

Chaves do catálogo: ${catalog.map((f) => f.key).join(', ')}`;
  const out = await ai.json({ task: 'analyze', userId, tier: 'writer', system: [CORE_SYSTEM, prefs], schema: ANALYSIS_SCHEMA, maxTokens: 48000, effort: 'high',
    messages: [{ role: 'user', content: prompt }] });
  return pseudo.decodeDeep(out);
}

// ======================================================================
// 4. Geração do relatório (streaming com marcadores de seção)
// ======================================================================
export function templateBrief(template, sectionsFilter) {
  const st = template?.structure;
  if (!st) return null;
  const secs = st.sections.filter((s) => s.type !== 'assinatura' && (!sectionsFilter || sectionsFilter.includes(s.key)));
  const style = st.style || {};
  return `Título do documento no modelo: ${st.document_title || '(sem título)'}
Perfil de escrita do modelo:
- Pessoa: ${style.person || '-'} | Tempos verbais: ${style.verb_tense || '-'} | Tom: ${style.tone || '-'}
- Organização dos parágrafos: ${style.paragraphing || '-'}
- Vocabulário recorrente: ${(style.vocabulary || []).join(', ') || '-'}
- Construções típicas: ${(style.typical_constructions || []).join(' | ') || '-'}

Seções (na ordem obrigatória):
${secs.map((s) => `@@ ${s.key} — "${s.title}" (${s.type}${s.required ? ', obrigatória' : ', opcional'}; profundidade ${s.depth})
   Finalidade: ${s.purpose}
   Conteúdo esperado: ${s.expected_content}
   Depende de: ${(s.data_sources || []).join(', ') || '-'}${s.example_excerpt ? `\n   Exemplo da escrita da terapeuta: "${s.example_excerpt}"` : ''}`).join('\n')}`;
}

export function generationPrompt({ block, template, report, extraInstruction }) {
  const brief = templateBrief(template, null);
  const defaults = defaultSectionsFor(report.kind);
  const secs = template?.structure?.sections?.filter((s) => s.type === 'texto' || s.type === 'objetivos') || defaults;
  return `${block}

${brief ? `# Modelo da terapeuta (referência obrigatória)\n${brief}` : `# Estrutura padrão (nenhum modelo cadastrado)\n${defaults.map((s) => `@@ ${s.key} — "${s.title}": ${s.purpose}`).join('\n')}`}

# Tarefa
Redija o documento "${kindLabel(report.kind)}" seguindo rigorosamente a estrutura e o estilo do modelo. Escreva SOMENTE as seções de texto e de objetivos listadas abaixo (os dados de identificação e a assinatura são inseridos automaticamente pelo sistema):
${secs.map((s) => `- ${s.key}: ${s.title}`).join('\n')}

Regras de redação:
- Use apenas os dados do bloco <dados_clinicos>. Cada seção deve refletir exclusivamente esta criança.
- Respeite a profundidade de cada seção e o perfil de escrita do modelo; imite a construção textual da terapeuta, não o conteúdo dos exemplos.
- Sistemas ou áreas marcados como NÃO AVALIADO devem ser mencionados como não avaliados quando a seção os abranger; nunca descreva como "sem alterações".
- Relações marcadas como HIPÓTESE NÃO CONFIRMADA não podem ser afirmadas. Só use formulações de hipótese se a seção comportar e se forem úteis; prefira omitir.
- A conclusão (se houver) apresenta os principais achados, potencialidades e dificuldades, relaciona aspectos sensoriais e ocupacionais quando sustentado, descreve impactos na participação e aponta necessidades terapêuticas — sem diagnósticos.
- Objetivos: use os objetivos aprovados do plano, quando existirem; se não houver objetivos aprovados, proponha objetivos funcionais e mensuráveis coerentes com as necessidades identificadas e registre na lista de pendências que precisam de aprovação.
- Nada de títulos dentro do texto das seções, listas desnecessárias ou repetições entre seções. Use "- " no início da linha apenas quando o modelo usar listas naquela seção. Negrito com **texto** só se o modelo usar.
- Se faltar informação para uma seção obrigatória, escreva somente o que os dados sustentam e registre a pendência.
${extraInstruction ? `- Orientação adicional da terapeuta: ${extraInstruction}` : ''}

# Formato de saída (obrigatório)
Para cada seção, uma linha com o marcador e a chave, seguida do texto:
@@SECAO:chave@@
texto da seção
Ao final, sempre:
@@PENDENCIAS@@
- uma linha por informação que precisa de confirmação ou complementação da terapeuta (ou "- nenhuma")
Não escreva nada antes do primeiro marcador.`;
}

export const DEFAULT_SECTIONS = [
  { key: 'motivo', title: 'Motivo do encaminhamento e queixa principal', type: 'texto', purpose: 'queixa, motivo e quem encaminhou' },
  { key: 'historico', title: 'Histórico e contexto', type: 'texto', purpose: 'desenvolvimento, acompanhamentos, família e rotina' },
  { key: 'procedimentos', title: 'Procedimentos de avaliação', type: 'texto', purpose: 'como a avaliação foi realizada: observação clínica, entrevistas e instrumentos, com datas' },
  { key: 'sensorial', title: 'Processamento sensorial', type: 'texto', purpose: 'achados por sistema sensorial, modulação e discriminação; sistemas não avaliados declarados' },
  { key: 'praxis', title: 'Aspectos motores e práxicos', type: 'texto', purpose: 'práxis, controle postural, coordenação' },
  { key: 'participacao', title: 'Desempenho ocupacional', type: 'texto', purpose: 'AVDs, sono, brincar, escola e participação social' },
  { key: 'conclusao', title: 'Considerações finais', type: 'texto', purpose: 'síntese, potencialidades, dificuldades, impactos e necessidades terapêuticas' },
  { key: 'objetivos', title: 'Objetivos terapêuticos', type: 'objetivos', purpose: 'objetivos de curto, médio e longo prazo' },
  { key: 'orientacoes', title: 'Orientações e encaminhamentos', type: 'texto', purpose: 'orientações à família e escola, encaminhamentos' },
];

// Estruturas padrão por tipo de documento (usadas quando não há modelo cadastrado).
export const DEFAULT_SECTIONS_BY_KIND = {
  avaliacao_inicial: DEFAULT_SECTIONS,
  reavaliacao: [
    { key: 'periodo', title: 'Período de acompanhamento', type: 'texto', purpose: 'tempo de acompanhamento, frequência e intercorrências desde a avaliação anterior' },
    ...DEFAULT_SECTIONS.filter((s) => !['motivo', 'orientacoes'].includes(s.key)).map((s) => (s.key === 'conclusao' ? { ...s, purpose: 'síntese comparando com o documento anterior quando os dados permitirem, potencialidades, dificuldades persistentes e necessidades atuais' } : s)),
    { key: 'orientacoes', title: 'Orientações e encaminhamentos', type: 'texto', purpose: 'orientações à família e escola, encaminhamentos' },
  ],
  evolucao: [
    { key: 'periodo', title: 'Período e frequência dos atendimentos', type: 'texto', purpose: 'período, frequência, faltas e intercorrências' },
    { key: 'abordagem', title: 'Abordagem terapêutica', type: 'texto', purpose: 'abordagem e estratégias utilizadas no período' },
    { key: 'objetivos_andamento', title: 'Andamento dos objetivos terapêuticos', type: 'objetivos', purpose: 'andamento de cada objetivo com as evidências registradas' },
    { key: 'evolucao', title: 'Evolução observada', type: 'texto', purpose: 'conquistas, dificuldades persistentes e novas dificuldades, com a fonte de cada informação' },
    { key: 'participacao', title: 'Participação ocupacional', type: 'texto', purpose: 'mudanças na participação em casa, na escola e no brincar' },
    { key: 'consideracoes', title: 'Considerações e próximos passos', type: 'texto', purpose: 'síntese, continuidade do acompanhamento e ajustes no plano' },
    { key: 'orientacoes', title: 'Orientações', type: 'texto', purpose: 'orientações à família e à escola' },
  ],
  outro: [
    { key: 'conteudo', title: 'Descrição', type: 'texto', purpose: 'conteúdo do documento conforme os registros' },
    { key: 'consideracoes', title: 'Considerações', type: 'texto', purpose: 'síntese e encaminhamentos' },
  ],
};
export const defaultSectionsFor = (kind) => DEFAULT_SECTIONS_BY_KIND[kind] || DEFAULT_SECTIONS;

export function parseGenerated(text) {
  const sections = {};
  const pending = [];
  const re = /@@SECAO:([^@\n]+)@@/g;
  const marks = [];
  let m;
  while ((m = re.exec(text))) marks.push({ key: m[1].trim(), start: m.index, end: re.lastIndex });
  const pIdx = text.indexOf('@@PENDENCIAS@@');
  marks.forEach((mk, i) => {
    const stop = i + 1 < marks.length ? marks[i + 1].start : (pIdx > mk.end ? pIdx : text.length);
    sections[mk.key] = text.slice(mk.end, stop).trim();
  });
  if (pIdx >= 0) {
    for (const line of text.slice(pIdx + 14).split('\n')) {
      const t = line.replace(/^[-•*]\s*/, '').trim();
      if (t && !/^nenhuma\.?$/i.test(t)) pending.push(t);
    }
  }
  return { sections, pending };
}

export async function generate({ userId, prefs, block, template, report, extraInstruction, onText, signal }) {
  const ai = await getProvider();
  return ai.stream({ task: 'report.generate', userId, tier: 'writer', system: [CORE_SYSTEM, prefs], maxTokens: 64000, effort: 'high', onText, signal,
    messages: [{ role: 'user', content: generationPrompt({ block, template, report, extraInstruction }) }] });
}

// ======================================================================
// 5. Reescrita de trecho / seção e transformação de anotações em texto técnico
// ======================================================================
const REWRITE_SCHEMA = S.obj({ text: S.str, notes: S.arr(S.str) });

export async function rewrite({ userId, prefs, block, mode, text, instruction, sectionTitle, sectionPurpose, styleHint, pseudo }) {
  const ai = await getProvider();
  const tasks = {
    technical: `Transforme as anotações espontâneas da terapeuta em uma descrição técnica, organizada e coerente, em terceira pessoa, SEM modificar o significado, sem acrescentar fatos, interpretações ou hipóteses que não estejam no texto e sem omitir informações. Preserve a distinção entre o que foi observado e o que foi relatado. Em "notes", aponte ambiguidades que a terapeuta deveria esclarecer.`,
    section: `Reescreva a seção "${sectionTitle}" (${sectionPurpose || 'seção do relatório'}) do documento, usando apenas os dados clínicos fornecidos e mantendo o estilo do modelo. ${instruction ? `Orientação da terapeuta: ${instruction}.` : ''} Em "notes", liste informações que precisam de confirmação.`,
    passage: `Reescreva somente o trecho indicado conforme a orientação da terapeuta: "${instruction || 'melhorar a redação técnica'}". Mantenha todos os fatos, não acrescente informações e mantenha o estilo do documento.`,
  };
  const content = `${block || ''}

${styleHint ? `Perfil de escrita do modelo: ${styleHint}\n` : ''}${tasks[mode]}

<texto_original>
${pseudo.encode(text || '')}
</texto_original>

Devolva em "text" apenas o texto final, sem título.`;
  const out = await ai.json({ task: `rewrite.${mode}`, userId, tier: mode === 'section' ? 'writer' : 'fast', system: [CORE_SYSTEM, prefs], schema: REWRITE_SCHEMA, maxTokens: 24000,
    messages: [{ role: 'user', content }] });
  return pseudo.decodeDeep(out);
}

// ======================================================================
// 6. Revisão inteligente
// ======================================================================
const REVIEW_SCHEMA = S.obj({
  overall: S.str,
  issues: S.arr(S.obj({
    category: S.en(['informacao_ausente', 'contradicao', 'gramatica', 'terminologia', 'repeticao', 'conclusao_incoerente', 'afirmacao_sem_sustentacao', 'desvio_do_modelo', 'requer_confirmacao']),
    severity: S.en(['alta', 'média', 'baixa']),
    section_key: S.str, excerpt: S.str, problem: S.str, suggestion: S.str, replacement: S.str,
  })),
});

export async function review({ userId, prefs, block, template, sections, pseudo }) {
  const ai = await getProvider();
  const brief = templateBrief(template, null);
  const prompt = `${block}

${brief ? `# Modelo da terapeuta\n${brief}\n` : ''}
# Documento a revisar
${sections.map((s) => `@@ ${s.key} — ${s.title}\n${pseudo.encode(s.content || '(vazia)')}`).join('\n\n')}

# Tarefa
Revise o documento antes da aprovação, comparando-o com os dados clínicos. Verifique:
- informações importantes ausentes; contradições internas ou com os dados; erros gramaticais e de concordância; terminologia técnica incorreta ou fora de contexto; repetições; conclusão incoerente com os achados; afirmações sem sustentação nos dados (inclusive hipóteses apresentadas como fato e "não avaliado" descrito como normal); desvios da estrutura do modelo; trechos que exigem confirmação da terapeuta.
Para cada problema: "section_key" da seção; "excerpt" com o trecho EXATO copiado do documento (vazio se o problema for ausência); "problem"; "suggestion"; e "replacement" com o texto que substitui exatamente o excerpt (vazio se não houver substituição segura).
Não aponte preferências de estilo irrelevantes. "overall": avaliação geral em duas ou três frases.`;
  const out = await ai.json({ task: 'review', userId, tier: 'writer', system: [CORE_SYSTEM, prefs], schema: REVIEW_SCHEMA, maxTokens: 48000, effort: 'high',
    messages: [{ role: 'user', content: prompt }] });
  return pseudo.decodeDeep(out);
}

// ======================================================================
// 7. Objetivos terapêuticos
// ======================================================================
const GOALS_SCHEMA = S.obj({
  rationale: S.str,
  goals: S.arr(S.obj({
    term: S.en(['curto', 'medio', 'longo']), domain: S.str, text: S.str, measure: S.str,
    functional_link: S.str, strategies: S.arr(S.str), based_on: S.str,
  })),
});

export async function suggestGoals({ userId, prefs, block, existingGoals, focus, pseudo }) {
  const ai = await getProvider();
  const prompt = `${block}

${existingGoals.length ? `# Objetivos já existentes no plano (não repita)\n${existingGoals.map((g) => `- [${g.term} | ${g.status}] ${pseudo.encode(g.text)}`).join('\n')}\n` : ''}
# Tarefa
Sugira objetivos terapêuticos individualizados para revisão da terapeuta, baseados apenas nas necessidades identificadas nos dados.
- Distribua entre curto, médio e longo prazo, priorizando participação nas atividades cotidianas e habilidades relacionadas ao processamento sensorial e à práxis.
- Cada objetivo: claro, funcional e, sempre que possível, mensurável (comportamento observável, condição, critério e prazo de referência em "measure").
- "functional_link": como o objetivo se relaciona à participação da criança.
- "strategies": estratégias terapêuticas e possibilidades de intervenção coerentes com a abordagem de Integração Sensorial de Ayres e com a participação ocupacional.
- "based_on": quais registros sustentam o objetivo.
${focus ? `- Foco pedido pela terapeuta: ${focus}` : ''}
Sugira de 4 a 9 objetivos no total, sem extrapolar os dados.`;
  const out = await ai.json({ task: 'goals.suggest', userId, tier: 'writer', system: [CORE_SYSTEM, prefs], schema: GOALS_SCHEMA, maxTokens: 24000,
    messages: [{ role: 'user', content: prompt }] });
  return pseudo.decodeDeep(out);
}

// ======================================================================
// 8. Comparação inteligente entre dois documentos
// ======================================================================
const item = S.obj({ item: S.str, before: S.str, after: S.str });
const COMPARE_SCHEMA = S.obj({
  summary: S.str,
  developed: S.arr(item), improvements: S.arr(item), persistent: S.arr(item), new_difficulties: S.arr(item),
  participation_changes: S.arr(item), goal_changes: S.arr(item), limitations: S.arr(S.str),
});

export async function compare({ userId, older, newer, pseudo }) {
  const ai = await getProvider();
  const fmt = (d) => (d ? d.split('-').reverse().join('/') : 'data não informada');
  const doc = (r) => `<dados_clinicos>\n${kindLabel(r.kind)} de ${fmt(r.assessment_date)}\n${(r.content?.sections || []).filter((s) => s.type !== 'identificacao' && !s.hidden).map((s) => `## ${s.title}\n${pseudo.encode(s.content || '')}`).join('\n\n')}\n</dados_clinicos>`;
  const prompt = `# Documento anterior (${fmt(older.assessment_date)})
${doc(older)}

# Documento atual (${fmt(newer.assessment_date)})
${doc(newer)}

# Tarefa
Compare os dois documentos da mesma criança, fundamentando-se apenas no que está escrito e nas datas de cada um. Para cada item, "before" descreve o registro no documento anterior e "after" no atual (use "não registrado" quando o documento não abordar o ponto). Identifique: habilidades desenvolvidas ("developed"), evoluções observadas ("improvements"), dificuldades persistentes ("persistent"), novas dificuldades relatadas ou observadas ("new_difficulties"), mudanças na participação ocupacional ("participation_changes") e alterações nos objetivos terapêuticos ("goal_changes"). Ausência de menção não é evolução: registre em "limitations" quando os documentos não permitirem comparar um ponto. "summary": síntese técnica da comparação.`;
  const out = await ai.json({ task: 'compare', userId, tier: 'writer', system: CORE_SYSTEM, schema: COMPARE_SCHEMA, maxTokens: 32000,
    messages: [{ role: 'user', content: prompt }] });
  return pseudo.decodeDeep(out);
}

// ======================================================================
// 9. Importação de avaliações já realizadas
// ======================================================================
// A IA NÃO reescreve o documento: devolve apenas a classificação e as faixas de linhas de cada seção.
// O texto de cada seção é recortado do original pelo servidor, preservando exatamente o que a terapeuta escreveu.
const CONF = S.en(['alta', 'média', 'baixa']);
const IMPORT_SCHEMA = S.obj({
  is_assessment_document: S.bool,
  kind_guess: S.en(REPORT_KINDS.map((k) => k.v)),
  kind_confidence: CONF,
  kind_rationale: S.str,
  template_index: S.int,
  template_confidence: CONF,
  template_rationale: S.str,
  document_title: S.str,
  assessment_date: S.str,
  assessment_date_line: S.int,
  assessment_date_confidence: CONF,
  sections: S.arr(S.obj({
    title: S.str, heading_line: S.int, start_line: S.int, end_line: S.int,
    type: S.en(['identificacao', 'texto', 'objetivos', 'assinatura']),
    template_section_key: S.str, confidence: CONF,
  })),
  fields: S.arr(S.obj({ field_key: S.str, start_line: S.int, end_line: S.int, excerpt: S.str, kind: S.en(['literal', 'interpretado']), option: S.str })),
  instruments: S.arr(S.obj({ name: S.str, line: S.int })),
  unrecognized: S.arr(S.obj({ start_line: S.int, end_line: S.int, reason: S.str })),
  warnings: S.arr(S.str),
  summary: S.str,
});

export async function analyzeImport({ userId, numberedText, templates, catalog }) {
  const ai = await getProvider();
  const prompt = `A terapeuta está importando para a plataforma uma avaliação que ELA JÁ REALIZOU e registrou anteriormente. Sua tarefa é apenas reconhecer a estrutura do documento — nunca reescrever, resumir, completar ou corrigir o conteúdo.

O documento vem com as linhas numeradas (L1, L2…). Nomes da criança e dos responsáveis e a data de nascimento foram substituídos por marcadores ([CRIANÇA], [RESPONSÁVEL 1], [DATA DE NASCIMENTO]). Mantenha os marcadores se precisar citá-los.

Responda:
- "is_assessment_document": false se o arquivo claramente não for uma avaliação/relatório de terapia (ex.: nota fiscal, laudo de outro profissional, receita). Mesmo assim preencha o restante como conseguir.
- "kind_guess" e "kind_confidence": avaliacao_inicial, reavaliacao, evolucao (relatório de evolução/acompanhamento) ou outro. "kind_rationale": em uma frase, o que no texto indica o tipo.
- "template_index": índice do modelo de relatório cadastrado (lista abaixo) com a mesma estrutura de seções, ou -1 se nenhum corresponder. Compare títulos e ordem das seções; não force correspondência. "template_confidence" e "template_rationale".
- "document_title": o título do documento exatamente como escrito (vazio se não houver).
- "assessment_date": data em que a avaliação foi realizada ou o documento emitido, no formato AAAA-MM-DD, SOMENTE se estiver escrita no documento; "assessment_date_line": a linha onde está. Nunca use a data de nascimento. Se houver só um período (ex.: "março a maio de 2024"), use a data final escrita e confiança "baixa". Se não houver data, deixe "" e linha 0.
- "sections": TODAS as seções do documento, na ordem. "heading_line": linha do título da seção (0 se o trecho não tiver título); "start_line"/"end_line": primeira e última linha do CONTEÚDO (sem o título). As seções devem cobrir todo o texto relevante, sem sobreposição. Um cabeçalho institucional no topo pode ficar fora. "title": o título exatamente como escrito (para trecho sem título, um rótulo curto como "Texto inicial"). "type": identificacao (dados cadastrais), objetivos, assinatura (fechamento, local/data, assinatura) ou texto. "template_section_key": a chave da seção equivalente no modelo escolhido, ou "".
- "fields": trechos do documento que correspondem a campos do formulário de avaliação da plataforma (catálogo abaixo). "excerpt" deve ser CÓPIA LITERAL do texto das linhas indicadas (pode ser parte de uma linha), sem nenhuma alteração. kind "literal" para campos de texto. Para campos de seleção (select), use kind "interpretado" e em "option" uma opção EXISTENTE do catálogo, somente quando o texto disser isso de forma explícita; caso contrário não inclua. Não mapeie dados de identificação. Prefira poucos mapeamentos corretos a muitos duvidosos.
- "instruments": instrumentos padronizados citados (nome como escrito e linha).
- "unrecognized": trechos que você não conseguiu interpretar com segurança (ilegíveis, truncados, fora de contexto), com o motivo.
- "warnings": pontos que a terapeuta deve conferir (ex.: texto aparentemente cortado, páginas faltando, OCR com erros, data ambígua, duas crianças no mesmo arquivo).
- "summary": uma frase descrevendo o documento (tipo, áreas avaliadas), sem dados pessoais.
Não invente nada. Quando não souber, deixe vazio e informe em "warnings".

# Modelos de relatório cadastrados
${templates.length ? templates.map((t, i) => `[${i}] ${t.name} (${kindLabel(t.kind)}): ${t.sections.map((s) => `${s.key}="${s.title}"`).join('; ')}`).join('\n') : '(nenhum)'}

# Catálogo de campos do formulário (chave | rótulo | tipo | opções)
${catalog.map((f) => `${f.key} | ${f.label} | ${f.type}${f.options && f.type === 'select' ? ` | ${f.options.join(' / ')}` : ''}`).join('\n')}

<documento>
${numberedText}
</documento>`;
  return ai.json({ task: 'import.analyze', userId, tier: 'writer', system: CORE_SYSTEM, schema: IMPORT_SCHEMA, maxTokens: 48000,
    messages: [{ role: 'user', content: prompt }] });
}

// Leitura avançada (opcional, autorizada pela terapeuta em cada envio): transcrição literal de imagem ou PDF escaneado.
const TRANSCRIBE_SCHEMA = S.obj({ lines: S.arr(S.str), illegible: S.arr(S.str), notes: S.str });

export async function transcribeDocument({ userId, blocks }) {
  const ai = await getProvider();
  const content = [...blocks, { type: 'text', text: `Transcreva LITERALMENTE todo o texto deste documento (avaliação de terapia ocupacional), na ordem de leitura, uma linha por item em "lines" (linha vazia "" entre parágrafos; tabelas com células separadas por " | "). Não corrija, não resuma, não complete e não traduza. Palavras ilegíveis: escreva [ilegível] no lugar e liste o contexto em "illegible". Ignore carimbos e rubricas sem texto. Em "notes", informe problemas de leitura (página cortada, borrada, inclinada).` }];
  return ai.json({ task: 'import.transcribe', userId, tier: 'fast', system: 'Você transcreve documentos com fidelidade absoluta, caractere por caractere.', schema: TRANSCRIBE_SCHEMA, maxTokens: 32000,
    messages: [{ role: 'user', content }] });
}
