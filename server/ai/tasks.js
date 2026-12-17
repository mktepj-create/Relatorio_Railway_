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
${report.consolidation ? `
# Relatório consolidado (regras adicionais obrigatórias)
Este é um RELATÓRIO ÚNICO que reúne todos os documentos do histórico da criança (D1, D2…) e a complementação da terapeuta.
- Integre as informações de TODOS os documentos e da complementação numa visão única da criança, organizada pelas seções do modelo. Não faça um resumo por documento, não copie trechos literalmente e não repita a mesma informação em seções diferentes (use a lista de informações repetidas).
- Todas as informações marcadas como ESSENCIAIS precisam aparecer no texto.
- Respeite a cronologia: quando houver evolução ao longo do tempo, situe cada registro pela data ou pelo documento (ex.: "Na avaliação de março de 2024…; na reavaliação de setembro de 2024…").
- Relacione achados de documentos diferentes somente quando os próprios registros sustentarem a relação.
- Um documento pode trazer em branco, ou com dúvida, o que outro documento informa ou esclarece: use as listas de "lacunas preenchidas" e "dúvidas esclarecidas" — nunca escreva que uma informação não foi informada se outro documento a traz, e apresente o esclarecimento situado no tempo (ex.: "inicialmente em investigação; em 2024, laudo neuropediátrico confirmou…").
- Divergências: se a complementação da terapeuta trouxer esclarecimento, use-o; caso contrário, não escolha uma versão — descreva o que cada registro diz ou omita o ponto, e liste a divergência nas pendências.
- Pontuações, escores, percentis e classificações: somente exatamente como registrados nos documentos, com o instrumento e a data. Nunca calcule, compare numericamente ou interprete além do que o documento diz.
- A complementação da terapeuta é informação atual da terapeuta: integre-a ao texto sem atribuí-la a um documento.
- Seções do modelo sem dados suficientes nos documentos nem na complementação: escreva apenas o que existe e registre nas pendências a complementação necessária (seção e o que falta).
- Nunca invente resultados, diagnósticos, pontuações, comportamentos ou informações clínicas.` : ''}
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

export async function rewrite({ userId, prefs, block, mode, text, instruction, sectionTitle, sectionPurpose, styleHint, pseudo, action = '' }) {
  const ai = await getProvider();
  const tasks = {
    technical: `Transforme as anotações espontâneas da terapeuta em uma descrição técnica, organizada e coerente, em terceira pessoa, SEM modificar o significado, sem acrescentar fatos, interpretações ou hipóteses que não estejam no texto e sem omitir informações. Preserve a distinção entre o que foi observado e o que foi relatado. Em "notes", aponte ambiguidades que a terapeuta deveria esclarecer.`,
    section: `Reescreva a seção "${sectionTitle}" (${sectionPurpose || 'seção do relatório'}) do documento, usando apenas os dados clínicos fornecidos e mantendo o estilo do modelo. ${instruction ? `Orientação da terapeuta: ${instruction}.` : ''} Em "notes", liste informações que precisam de confirmação.`,
    passage: action === 'complementar'
      ? `Complemente o trecho indicado usando SOMENTE informações presentes em <dados_clinicos> (documentos, registros e complementação da terapeuta). ${instruction ? `Orientação da terapeuta: "${instruction}". ` : ''}Preserve todo o conteúdo e o sentido do trecho original; apenas acrescente explicação ou detalhes que estejam nos dados. Em "notes", liste cada informação acrescentada e de onde veio (documento ou registro). Se os dados não tiverem nada a acrescentar, devolva o trecho sem mudanças e diga isso em "notes".`
      : `Reescreva somente o trecho indicado conforme a orientação da terapeuta: "${instruction || 'melhorar a redação técnica'}". Preserve o significado: mantenha todos os fatos, não acrescente informações clínicas, não omita informações e mantenha o estilo do documento.`,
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

export async function review({ userId, prefs, block, template, sections, pseudo, consolidated = false }) {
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
Não aponte preferências de estilo irrelevantes. "overall": avaliação geral em duas ou três frases.${consolidated ? `

# Auditoria do relatório consolidado (obrigatória)
Os dados clínicos incluem os documentos do histórico (D1, D2…), a consolidação e a complementação da terapeuta. Verifique também:
- INTEGRIDADE: cada informação ESSENCIAL está no relatório? Para cada uma ausente, crie um problema "informacao_ausente" citando o código do documento de origem em "problem". Informações relevantes de algum documento que ficaram de fora também devem ser apontadas.
- ATRIBUIÇÃO: o texto atribui a um documento, data ou fonte algo que veio de outro, ou trata a complementação da terapeuta como se fosse de um documento? Algum trecho parece ser de outra criança? Use "contradicao" ou "requer_confirmacao".
- COERÊNCIA: o relatório resolve uma divergência entre documentos sem esclarecimento da terapeuta? Conclusões sem fundamento nos registros? Interpretações que extrapolam os dados? Pontuações diferentes das registradas? Use "contradicao", "conclusao_incoerente" ou "afirmacao_sem_sustentacao".
- QUALIDADE: tópicos do modelo, repetições, linguagem, fluidez, gramática, formatação.
Nunca proponha em "replacement" um texto com informação que não esteja nos registros: quando faltar dado, deixe "replacement" vazio e peça complementação.` : ''}`;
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

// ======================================================================
// 10. Relatório consolidado — leitura completa de cada documento
// ======================================================================
export const SOURCE_DOMAINS = [
  ['queixa_encaminhamento', 'Queixa e encaminhamento'], ['historico', 'Histórico e desenvolvimento'], ['contexto_familiar', 'Família, rotina e contexto'],
  ['acompanhamentos', 'Acompanhamentos e diagnósticos informados'], ['sensorial_tatil', 'Sistema tátil'], ['sensorial_vestibular', 'Sistema vestibular'],
  ['sensorial_proprioceptivo', 'Sistema proprioceptivo'], ['sensorial_auditivo', 'Sistema auditivo'], ['sensorial_visual', 'Sistema visual'],
  ['sensorial_olfativo_gustativo', 'Olfativo e gustativo / oral'], ['sensorial_interoceptivo', 'Interocepção'], ['modulacao_regulacao', 'Modulação e regulação'],
  ['praxis_motor', 'Práxis, postura e coordenação'], ['motor_fino', 'Motricidade fina e grafomotricidade'], ['avd', 'Atividades de vida diária (alimentação, vestuário, higiene, sono)'],
  ['brincar', 'Brincar'], ['escola', 'Participação escolar'], ['social_comportamento', 'Interação social e comportamento'], ['instrumentos', 'Instrumentos e resultados'],
  ['conclusao', 'Conclusões e hipóteses do profissional'], ['objetivos_plano', 'Objetivos e plano terapêutico'], ['orientacoes_encaminhamentos', 'Orientações e encaminhamentos'],
  ['evolucao', 'Evolução registrada'], ['outro', 'Outros'],
];
export const domainLabel = (k) => SOURCE_DOMAINS.find((d) => d[0] === k)?.[1] || k;

const READ_SCHEMA = S.obj({
  document_type: S.str,
  author_role: S.str,
  document_date: S.str,
  document_date_line: S.int,
  period: S.str,
  summary: S.str,
  items: S.arr(S.obj({
    domain: S.en(SOURCE_DOMAINS.map((d) => d[0])),
    statement: S.str,
    quote: S.str,
    start_line: S.int, end_line: S.int,
    basis: S.en(['observacao', 'relato_familia', 'relato_escola', 'instrumento', 'outro_profissional', 'conclusao_profissional', 'nao_especificado']),
    date_ref: S.str,
    importance: S.en(['essencial', 'relevante', 'complementar']),
  })),
  scores: S.arr(S.obj({ instrument: S.str, measure: S.str, value: S.str, classification: S.str, start_line: S.int, end_line: S.int })),
  conclusions: S.arr(S.obj({ text: S.str, quote: S.str, start_line: S.int, end_line: S.int })),
  unreadable: S.arr(S.str),
  other_child_signals: S.arr(S.str),
  blank_fields: S.arr(S.str),
  doubts: S.arr(S.obj({ text: S.str, quote: S.str, start_line: S.int, end_line: S.int })),
});

export async function readSource({ userId, numberedText, part, parts, filename }) {
  const ai = await getProvider();
  const prompt = `Você está lendo INTEGRALMENTE um documento do histórico de uma criança atendida em Terapia Ocupacional (Integração Sensorial de Ayres). As informações serão cruzadas com outros documentos para elaborar um relatório único. ${parts > 1 ? `Este é o trecho ${part} de ${parts} do documento; extraia tudo deste trecho.` : ''}

As linhas estão numeradas (L1, L2…). Nomes e data de nascimento foram trocados por marcadores ([CRIANÇA], [RESPONSÁVEL n], [DATA DE NASCIMENTO]); mantenha os marcadores.

Extraia TODA informação clínica ou funcional relevante — não resuma o documento em poucas linhas e não pule partes:
- "items": um item por informação (achado, comportamento observado, relato, dado de história, resultado, hipótese, conclusão, objetivo, orientação). Percorra o documento do início ao fim. "statement": a informação escrita de forma objetiva e fiel, sem acrescentar nada nem interpretar além do texto. "quote": CÓPIA LITERAL do trecho do documento que sustenta a informação (pode ser parte de uma linha). "start_line"/"end_line": linhas do trecho. "basis": de onde vem a informação segundo o documento. "date_ref": data a que a informação se refere, se o texto disser (AAAA-MM-DD ou como escrito); senão "". "importance": essencial (não pode faltar num relatório: achados principais, resultados, diagnósticos informados, conclusões, riscos), relevante ou complementar.
- "scores": todo resultado de instrumento padronizado, pontuação, escore, percentil, classificação ou quadrante, com o valor EXATAMENTE como escrito. Nunca calcule, converta ou complete valores.
- "conclusions": conclusões e considerações finais do profissional, literais em "quote".
- "document_type": tipo do documento como se apresenta (ex.: avaliação de terapia ocupacional, reavaliação, relatório escolar, laudo neuropediátrico, perfil sensorial). "author_role": profissão/origem do autor se indicada. "document_date": data do documento (AAAA-MM-DD) somente se escrita, com "document_date_line"; senão "" e 0. "period": período abrangido se houver.
- "unreadable": trechos ilegíveis, cortados ou sem sentido (erros de leitura).
- "other_child_signals": indícios de que o documento (ou parte dele) se refere a OUTRA criança (outro nome de criança, outra data de nascimento, outro sexo).
- "blank_fields": campos ou tópicos que o documento traz EM BRANCO ou sem resposta (ex.: "Escola: ____", "Diagnóstico: a confirmar", seção com título e sem texto, item de escala sem marcação). Nome curto do campo/tópico.
- "doubts": informações registradas com dúvida, de forma provisória ou pendente (ex.: "suspeita de", "a investigar", "aguardando laudo", "mãe não soube informar", "?"), com o trecho literal e as linhas. Um outro documento pode esclarecer esses pontos.
Nunca invente informações, pontuações, diagnósticos ou datas.

Arquivo: ${filename}
<documento>
${numberedText}
</documento>`;
  return ai.json({ task: 'source.read', userId, tier: 'writer', system: CORE_SYSTEM, schema: READ_SCHEMA, maxTokens: 64000,
    messages: [{ role: 'user', content: prompt }] });
}

// ======================================================================
// 11. Relatório consolidado — cruzamento das informações de todos os documentos
// ======================================================================
const ref = S.arr(S.str);
const CONSOLIDATE_SCHEMA = S.obj({
  overview: S.str,
  timeline: S.arr(S.obj({ date: S.str, doc: S.str, event: S.str })),
  themes: S.arr(S.obj({
    domain: S.en(SOURCE_DOMAINS.map((d) => d[0])),
    synthesis: S.str,
    evidence: ref,
    status: S.en(['consistente', 'evolucao', 'divergente', 'documento_unico']),
    chronology: S.str,
  })),
  repeated: S.arr(S.obj({ description: S.str, evidence: ref })),
  complementary: S.arr(S.obj({ description: S.str, evidence: ref })),
  divergences: S.arr(S.obj({ description: S.str, evidence: ref, detail: S.str, possible_reason: S.str, question_for_therapist: S.str })),
  essential: S.arr(S.obj({ item: S.str, evidence: ref })),
  gaps: S.arr(S.obj({ area: S.str, why: S.str })),
  attribution_warnings: S.arr(S.str),
  filled_gaps: S.arr(S.obj({ topic: S.str, missing_in: ref, provided_by: ref, value: S.str })),
  clarifications: S.arr(S.obj({ doubt: S.str, doubt_in: ref, clarified_by: ref, resolution: S.str })),
});

export async function consolidateSources({ userId, docsText, templateBrief: brief }) {
  const ai = await getProvider();
  const prompt = `Abaixo estão as informações extraídas, documento por documento, do histórico de UMA criança (D1, D2… em ordem cronológica; cada informação tem um código como D2.i5, D2.s1 para pontuações e D2.c1 para conclusões). Cruze e consolide TODO o conjunto para apoiar a redação de um relatório único.

- "timeline": a sequência cronológica dos registros (data como escrita, documento, o que aconteceu/foi registrado).
- "themes": para cada domínio com informação, uma síntese integrada de tudo o que os documentos dizem, citando em "evidence" os códigos que sustentam cada parte. "status": consistente (documentos concordam), evolucao (mudança ao longo do tempo — descreva em "chronology" com as datas), divergente (registros incompatíveis), documento_unico (só um documento trata do tema). Não deixe nenhuma informação de importância "essencial" ou "relevante" fora das sínteses.
- "repeated": informações que se repetem em mais de um documento (para não repetir no relatório).
- "complementary": informações que se completam entre documentos diferentes.
- "divergences": registros que não podem ser verdadeiros ao mesmo tempo ou que se contradizem (ex.: um diz independente, outro diz que precisa de ajuda total na mesma época; pontuações diferentes para o mesmo instrumento na mesma data). Diferenças explicadas pela passagem do tempo são evolução, não divergência. Para cada uma: "detail", "possible_reason" (só se o próprio texto sugerir; senão ""), e "question_for_therapist": pergunta objetiva para a terapeuta esclarecer.
- "essential": informações que NÃO podem ficar de fora do relatório final (resultados, diagnósticos informados, achados principais, conclusões, riscos, encaminhamentos), com os códigos.
- "gaps": áreas que o relatório normalmente aborda (veja o modelo abaixo) e para as quais os documentos não trazem dados suficientes.
- "attribution_warnings": sinais de que algum documento ou trecho pode ser de outra criança.
- "filled_gaps": informações que um documento traz EM BRANCO ou não aborda e que OUTRO documento informa (ex.: D1 deixa "Escola" em branco e D3 informa a escola; D2 não traz a história gestacional que está em D1). "missing_in": documentos sem a informação; "provided_by": códigos que a trazem; "value": a informação, como registrada. Campo em branco NUNCA é divergência: é lacuna preenchida por outro documento.
- "clarifications": dúvidas ou registros provisórios de um documento (veja "Dúvidas registradas") que outro documento esclarece (ex.: D1 "suspeita de TEA, aguardando avaliação" e D3 "laudo neuropediátrico confirma TEA nível 1"). "resolution": o que fica esclarecido, com a data quando houver. Se o esclarecimento for posterior, é evolução do quadro, não divergência.
- "overview": visão integrada da criança em poucas frases, sem conclusões que os documentos não sustentem.
Não invente nada, não calcule escores, não sugira diagnósticos. Use apenas os códigos existentes.

${brief ? `# Modelo de relatório da terapeuta (seções que o relatório final terá)\n${brief}\n` : ''}
# Informações extraídas dos documentos
${docsText}`;
  return ai.json({ task: 'consolidate', userId, tier: 'writer', system: CORE_SYSTEM, schema: CONSOLIDATE_SCHEMA, maxTokens: 64000, effort: 'high',
    messages: [{ role: 'user', content: prompt }] });
}

// ======================================================================
// 12. Questionários para os responsáveis — estrutura do documento (gestão documental)
// ======================================================================
const BLOCK_TYPES = ['secao', 'subtitulo', 'instrucao', 'pergunta', 'observacao', 'texto_terapeuta'];
export const ANSWER_TYPES = ['texto_curto', 'texto_longo', 'data', 'numero', 'sim_nao', 'escolha_unica', 'multipla_escolha', 'escala', 'nenhum'];
export const PREFILL = ['', 'nome_crianca', 'data_nascimento', 'idade', 'sexo', 'escola', 'nome_responsavel', 'parentesco', 'data_preenchimento'];
const FORM_SCHEMA = S.obj({
  blocks: S.arr(S.obj({
    type: S.en(BLOCK_TYPES),
    text: S.str,
    number: S.str,
    answer_type: S.en(ANSWER_TYPES),
    audience: S.en(['responsavel', 'terapeuta', 'identificacao']),
    binding: S.obj({ kind: S.en(['radio', 'checkboxes', 'checkbox', 'text', 'date_parts', 'text_lines', 'none']), field: S.str, fields: S.arr(S.obj({ name: S.str, role: S.str })) }),
    options: S.arr(S.obj({ value: S.str, label: S.str })),
    prefill: S.en(PREFILL),
  })),
  unreadable: S.arr(S.str),
  notes: S.str,
});

export async function structureFormPage({ userId, docName, pageNo, pageCount, image, linesText, widgetsText, learned, docx = false }) {
  const ai = await getProvider();
  const prompt = `Você é especialista em gestão documental e em Terapia Ocupacional infantil. Estamos digitalizando um questionário que a terapeuta envia aos pais/responsáveis ("${docName}"). ${docx ? 'Trecho do documento Word' : `Página ${pageNo} de ${pageCount}`}.

REGRA INEGOCIÁVEL: transcreva TODO texto exatamente como está no documento — mesmas palavras, acentos, maiúsculas, pontuação, numeração e ordem (inclusive erros de digitação do original). Não resuma, não corrija, não complete, não reescreva. Se algo estiver ilegível, escreva [ilegível] e liste em "unreadable".

Devolva "blocks" na ordem de leitura do documento, cobrindo TODO o conteúdo:
- "secao" (título de seção/bloco) e "subtitulo"; "instrucao" (orientações, legendas de escala, explicações aos pais); "observacao" (notas, rodapés relevantes); "pergunta" (todo item que exige resposta ou preenchimento); "texto_terapeuta" (conteúdo exclusivo da profissional: pontuações, somatórios, quadros de resultado, campos do examinador).
- Para cada pergunta: "text" (texto literal do item, sem o número), "number" (numeração impressa, ex.: "12", ou ""), "answer_type" (texto_curto, texto_longo, data, numero, sim_nao, escolha_unica, multipla_escolha, escala, nenhum), "audience": responsavel (os pais respondem), identificacao (dados de identificação), terapeuta (só a profissional preenche — nunca mostrar aos pais).
- "binding": como a resposta entra no documento. Use SOMENTE nomes de campos/controles da lista abaixo, exatamente como escritos. radio = grupo de opções ("field" = nome do grupo; "options[].value" = valor de exportação existente); checkboxes = várias caixas formando uma pergunta ("options[].value" = nome de cada caixa); checkbox = caixa única; text = campo de texto ("field"); date_parts = data em campos separados ("fields" com role dia/mes/ano); none = sem campo (só para textos). Cada campo da lista deve aparecer em exatamente um bloco (campos de resultado/pontuação: bloco "texto_terapeuta" com binding correspondente).
- "options[].label": rótulo literal da alternativa como aparece no documento (ex.: cabeçalho da coluna ou legenda). Não invente alternativas: se a alternativa só existe como número, use o número.
- "prefill": quando o campo é de identificação que o cadastro já tem (nome_crianca, data_nascimento, idade, sexo, escola, nome_responsavel, parentesco, data_preenchimento); senão "".
Não transforme perguntas abertas em fechadas. Não deixe nenhuma pergunta, instrução, alternativa ou campo de fora.
${learned ? `\n# Correções já aprovadas pela terapeuta em documentos anteriores (aplique o mesmo critério)\n${learned}\n` : ''}
# Texto ${docx ? 'do trecho (⟦c:chave⟧ marca a posição de cada controle)' : 'detectado na página (id, posição x/y em 0–1000 a partir do topo, texto)'}
${linesText}

# ${docx ? 'Controles do Word (chave | tipo | rótulo interno)' : 'Campos preenchíveis da página (nome | tipo | opções | posição x/y em 0–1000)'}
${widgetsText || '(nenhum)'}`;
  const content = image ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: image.toString('base64') } }, { type: 'text', text: prompt }] : prompt;
  return ai.json({ task: 'forms.structure', userId, tier: 'writer', system: 'Você transcreve e estrutura documentos com fidelidade absoluta. Nunca altera texto original.', schema: FORM_SCHEMA, maxTokens: 48000,
    messages: [{ role: 'user', content }] });
}

// Validação das respostas dos responsáveis (sem alterar nada: só sinaliza).
const VALIDATE_SCHEMA = S.obj({
  issues: S.arr(S.obj({
    question_id: S.str,
    category: S.en(['erro_preenchimento', 'incompleta', 'divergencia', 'interpretacao_clinica', 'esclarecimento']),
    severity: S.en(['alta', 'média', 'baixa']),
    problem: S.str,
    suggestion_for_therapist: S.str,
    question_for_family: S.str,
  })),
  summary: S.str,
});

export async function validateFormAnswers({ userId, formsText }) {
  const ai = await getProvider();
  const prompt = `Abaixo estão as respostas que os pais/responsáveis deram a questionários enviados pela terapeuta ocupacional (Integração Sensorial). Analise com olhar de terapeuta ocupacional infantil e de revisor de documentos.

Aponte apenas o que merece atenção:
- erro_preenchimento: formato incompatível (data impossível, número onde se esperava texto, opção marcada que não combina com o comentário), possível erro de digitação que prejudica a leitura;
- incompleta: resposta parcial, item importante sem resposta;
- divergencia: respostas que se contradizem dentro do mesmo questionário ou entre questionários (ex.: diz que a criança nunca se incomoda com barulho e em outro item que sempre tapa os ouvidos);
- interpretacao_clinica: respostas que pedem análise da terapeuta (não interprete clinicamente você mesmo; apenas indique o ponto);
- esclarecimento: resposta ambígua que vale perguntar à família.
Use "question_id" exatamente como indicado. Em "question_for_family", escreva uma pergunta simples e acolhedora para os pais, quando fizer sentido; senão "".
Nunca altere, complete ou "corrija" respostas. Não faça diagnósticos, não atribua comportamentos não informados e não apresente hipóteses como fatos.

${formsText}`;
  return ai.json({ task: 'forms.validate', userId, tier: 'fast', system: CORE_SYSTEM, schema: VALIDATE_SCHEMA, maxTokens: 12000, messages: [{ role: 'user', content: prompt }] });
}
