// Esquema do formulário de avaliação — fonte única para a interface, a IA e as verificações.
// Para adicionar campos, instrumentos ou etapas, edite apenas este arquivo.
// Valores ficam num objeto plano: { "sensorial.tatil.status": "...", "sensorial.tatil.padroes": [...] }

export const REPORT_KINDS = [
  { v: 'avaliacao_inicial', l: 'Avaliação inicial' },
  { v: 'reavaliacao', l: 'Reavaliação' },
  { v: 'evolucao', l: 'Relatório de evolução' },
  { v: 'outro', l: 'Outro documento' },
];
export const kindLabel = (v) => REPORT_KINDS.find((k) => k.v === v)?.l || v;

export const STATUS_LABELS = { rascunho: 'Em andamento', em_revisao: 'Aguardando revisão', aprovado: 'Aprovado' };

export const SOURCES = [
  { v: 'obs', l: 'Observação direta' },
  { v: 'resp', l: 'Relato dos responsáveis' },
  { v: 'escola', l: 'Relato da escola' },
  { v: 'instr', l: 'Instrumento padronizado' },
  { v: 'prof', l: 'Relato de outro profissional' },
];
export const sourceLabel = (v) => SOURCES.find((s) => s.v === v)?.l || v;

const SENSORY_STATUS = ['Não avaliado', 'Sem alterações observadas', 'Alterações observadas', 'Avaliado parcialmente'];
const PATTERNS = ['Hiperresponsividade', 'Hiporresponsividade', 'Busca sensorial', 'Evitação sensorial', 'Dificuldade de discriminação'];
const MOTOR_LEVEL = ['Não avaliado', 'Adequado para a faixa etária', 'Dificuldade leve', 'Dificuldade moderada', 'Dificuldade importante'];
const PARTICIPATION = ['Não avaliado', 'Independente para a idade', 'Realiza com supervisão', 'Necessita de ajuda parcial', 'Necessita de ajuda total', 'Não esperado para a idade'];

const sensoryGroup = (key, label, hint, behaviors) => ({
  key: `sensorial.${key}`, label, hint, statusKey: `sensorial.${key}.status`,
  fields: [
    { key: `sensorial.${key}.status`, label: 'Situação', type: 'select', options: SENSORY_STATUS, important: true },
    { key: `sensorial.${key}.padroes`, label: 'Padrões observados', type: 'chips', options: PATTERNS, showIf: 'altered' },
    { key: `sensorial.${key}.comportamentos`, label: 'Comportamentos (seleção rápida)', type: 'chips', options: behaviors, allowCustom: true, showIf: 'evaluated' },
    { key: `sensorial.${key}.descricao`, label: 'Comportamentos observados e respostas aos estímulos', type: 'text', showIf: 'evaluated', important: true,
      placeholder: 'Ex.: retirou rapidamente as mãos da massinha e pediu para limpar; tolerou após pausa com toque firme.' },
    { key: `sensorial.${key}.exemplos`, label: 'Exemplos práticos das sessões', type: 'text', showIf: 'evaluated' },
    { key: `sensorial.${key}.impactos`, label: 'Impactos nas atividades funcionais', type: 'text', showIf: 'evaluated',
      placeholder: 'Somente impactos observados ou relatados — não presuma.' },
    { key: `sensorial.${key}.fonte`, label: 'Fonte das informações', type: 'sources', showIf: 'evaluated', important: true },
  ],
});

const motorItem = (key, label, chips = []) => ({
  key: `motor.${key}`, label, statusKey: `motor.${key}.nivel`,
  fields: [
    { key: `motor.${key}.nivel`, label: 'Desempenho', type: 'select', options: MOTOR_LEVEL, important: true },
    ...(chips.length ? [{ key: `motor.${key}.achados`, label: 'Achados (seleção rápida)', type: 'chips', options: chips, allowCustom: true, showIf: 'evaluated' }] : []),
    { key: `motor.${key}.obs`, label: 'Descrição do desempenho', type: 'text', showIf: 'evaluated', important: true },
    { key: `motor.${key}.fonte`, label: 'Fonte', type: 'sources', showIf: 'evaluated' },
  ],
});

const partItem = (key, label, chips) => ({
  key: `participacao.${key}`, label, statusKey: `participacao.${key}.desempenho`,
  fields: [
    { key: `participacao.${key}.desempenho`, label: 'Desempenho', type: 'select', options: PARTICIPATION, important: true },
    { key: `participacao.${key}.desafios`, label: 'Desafios (seleção rápida)', type: 'chips', options: chips, allowCustom: true, showIf: 'evaluated' },
    { key: `participacao.${key}.obs`, label: 'Descrição', type: 'text', showIf: 'evaluated', important: true },
    { key: `participacao.${key}.fonte`, label: 'Fonte', type: 'sources', showIf: 'evaluated' },
  ],
});

export const STEPS = {
  contexto: {
    key: 'contexto', label: 'Histórico e contexto', short: 'Contexto',
    groups: [{
      key: 'contexto', label: 'Histórico e contexto', fields: [
        { key: 'contexto.queixa', label: 'Queixa principal', type: 'text', important: true },
        { key: 'contexto.encaminhamento', label: 'Motivo do encaminhamento e quem encaminhou', type: 'text', important: true },
        { key: 'contexto.desenvolvimento', label: 'Histórico do desenvolvimento', type: 'text', important: true,
          placeholder: 'Gestação, parto, marcos motores e de linguagem, intercorrências relatadas.' },
        { key: 'contexto.terapias', label: 'Acompanhamentos terapêuticos (atuais e anteriores)', type: 'chips', allowCustom: true,
          options: ['Fonoaudiologia', 'Psicologia', 'Fisioterapia', 'Psicopedagogia', 'Neuropediatria', 'Psiquiatria infantil', 'Musicoterapia', 'Terapia ocupacional anterior', 'Nenhum'] },
        { key: 'contexto.terapias_obs', label: 'Detalhes do histórico terapêutico', type: 'text' },
        { key: 'contexto.familia', label: 'Informações familiares relevantes', type: 'text' },
        { key: 'contexto.rotina', label: 'Rotina da criança', type: 'text', placeholder: 'Escola (período/série), sono, telas, atividades extras.' },
        { key: 'contexto.dificuldades', label: 'Dificuldades observadas no cotidiano', type: 'text', important: true },
        { key: 'contexto.fonte', label: 'Fonte das informações', type: 'sources', important: true },
      ],
    }],
  },
  sensorial: {
    key: 'sensorial', label: 'Avaliação sensorial', short: 'Sensorial',
    groups: [
      sensoryGroup('tatil', 'Sistema tátil', 'Toque, texturas, dor, temperatura, discriminação tátil.', [
        'Evita texturas (massinha, areia, tinta)', 'Incomoda-se com etiquetas, costuras ou roupas', 'Tolera mal o toque leve',
        'Reage intensamente a toques inesperados', 'Busca tocar objetos e pessoas constantemente', 'Leva objetos à boca com frequência',
        'Pouca percepção de sujeira em mãos ou rosto', 'Resistência a corte de cabelo ou unhas', 'Resistência à escovação dentária',
        'Dificuldade em identificar objetos pelo tato, sem ver', 'Baixa reação à dor ou temperatura']),
      sensoryGroup('vestibular', 'Sistema vestibular', 'Movimento, gravidade, aceleração, equilíbrio.', [
        'Insegurança quando os pés saem do chão', 'Medo de altura ou de balanços', 'Evita movimentos rotatórios',
        'Busca balançar, girar ou pular intensamente', 'Pouca ou nenhuma tontura após giros intensos', 'Enjoo em movimento (carro, balanço)',
        'Desequilíbrio frequente ou quedas', 'Movimenta-se constantemente', 'Reações de proteção lentas ou ausentes']),
      sensoryGroup('proprioceptivo', 'Sistema proprioceptivo', 'Posição do corpo, força, graduação do movimento.', [
        'Busca atividades de empurrar, puxar ou apertar', 'Gosta de se jogar, colidir ou pular', 'Força inadequada ao manusear objetos',
        'Pressão excessiva ou insuficiente no lápis', 'Morde objetos ou range os dentes', 'Dificuldade em graduar movimentos',
        'Esbarra em objetos e pessoas', 'Postura desabada, apoia-se em superfícies', 'Dificuldade em perceber a posição do corpo sem olhar']),
      sensoryGroup('visual', 'Sistema visual', 'Luz, estímulos visuais, discriminação e percepção visual.', [
        'Incomoda-se com luz intensa', 'Distrai-se com estímulos visuais', 'Dificuldade em localizar objetos em ambiente com muitos itens',
        'Fixação em objetos que giram ou brilham', 'Dificuldade de rastreio visual', 'Dificuldade com quebra-cabeças ou figura-fundo',
        'Evita contato visual', 'Aproxima muito os objetos dos olhos']),
      sensoryGroup('auditivo', 'Sistema auditivo', 'Sons, ruído, localização e discriminação auditiva.', [
        'Tapa os ouvidos diante de ruídos', 'Reage intensamente a sons inesperados', 'Incomoda-se em ambientes barulhentos',
        'Parece não ouvir quando chamado', 'Busca produzir sons ou barulhos', 'Dificuldade em seguir instruções com ruído de fundo',
        'Distrai-se com sons do ambiente']),
      sensoryGroup('gustativo', 'Sistema gustativo / oral', 'Sabores, texturas orais, exploração oral.', [
        'Seletividade alimentar por sabor', 'Seletividade por textura dos alimentos', 'Recusa alimentos novos',
        'Ânsia ou engasgo com certas texturas', 'Busca sabores intensos', 'Leva objetos não comestíveis à boca']),
      sensoryGroup('olfativo', 'Sistema olfativo', 'Odores e reações a cheiros.', [
        'Reage intensamente a cheiros', 'Recusa alimentos ou ambientes pelo cheiro', 'Cheira objetos e pessoas com frequência', 'Pouca percepção de odores']),
      sensoryGroup('interoceptivo', 'Interocepção', 'Sinais internos do corpo: fome, sede, eliminações, cansaço, emoções.', [
        'Dificuldade em perceber fome ou saciedade', 'Dificuldade em perceber sede', 'Não sinaliza necessidade de ir ao banheiro',
        'Dificuldade em perceber frio ou calor', 'Dificuldade em identificar cansaço', 'Dificuldade em reconhecer sinais corporais de emoções']),
      sensoryGroup('regulacao', 'Nível de alerta e autorregulação', 'Organização do comportamento diante dos estímulos.', [
        'Alterna entre agitação e apatia', 'Dificuldade em se acalmar após frustração', 'Organiza-se melhor com atividades de carga proprioceptiva',
        'Desorganiza-se em ambientes com muitos estímulos', 'Mantém-se organizado em atividades estruturadas', 'Necessita de pausas frequentes']),
    ],
  },
  motor: {
    key: 'motor', label: 'Aspectos motores e práxicos', short: 'Motor e práxis',
    groups: [
      motorItem('ideacao', 'Ideação', ['Brincar repetitivo ou pouco variado', 'Dificuldade em criar novas formas de usar objetos', 'Depende de modelo para iniciar a atividade']),
      motorItem('planejamento', 'Planejamento motor', ['Dificuldade em tarefas motoras novas', 'Necessita de várias tentativas para ajustar o movimento', 'Melhora com demonstração']),
      motorItem('sequenciamento', 'Sequenciamento', ['Dificuldade em circuitos com várias etapas', 'Omite ou inverte etapas', 'Dificuldade em antecipar a próxima ação']),
      motorItem('praxis', 'Práxis', ['Dificuldade em imitar posturas', 'Dificuldade em praxia oral', 'Dificuldade construtiva (blocos, encaixes)', 'Dificuldade em executar sob comando verbal']),
      motorItem('bilateral', 'Coordenação bilateral', ['Dificuldade em usar as duas mãos de forma coordenada', 'Evita cruzar a linha média', 'Dominância manual não definida', 'Dificuldade em pular com os dois pés']),
      motorItem('postural', 'Controle postural', ['Dificuldade em manter postura sentada', 'Dificuldade em postura prono-extensora', 'Dificuldade em flexão supina', 'Apoia a cabeça ou o tronco com frequência']),
      motorItem('equilibrio', 'Equilíbrio', ['Dificuldade em apoio unipodal', 'Desequilíbrio em superfícies instáveis', 'Dificuldade em andar sobre linha ou trave']),
      motorItem('fino', 'Coordenação motora fina', ['Preensão imatura do lápis', 'Dificuldade em recortar', 'Dificuldade em manipular objetos pequenos', 'Dificuldade com botões, zíperes ou cadarço']),
      motorItem('global', 'Coordenação motora global', ['Dificuldade em correr, saltar ou chutar', 'Dificuldade em arremessar ou receber bola', 'Movimentos pouco coordenados', 'Cansa-se rapidamente em atividades motoras']),
      motorItem('organizacao', 'Esquema e organização corporal', ['Dificuldade em nomear ou localizar partes do corpo', 'Dificuldade em noção espacial', 'Dificuldade em desenhar a figura humana']),
      motorItem('atividades', 'Desempenho nas atividades motoras'),
    ],
  },
  participacao: {
    key: 'participacao', label: 'Participação ocupacional', short: 'Participação',
    groups: [
      partItem('alimentacao', 'Alimentação', ['Seletividade alimentar', 'Dificuldade com talheres', 'Não permanece sentado às refeições', 'Recusa alimentos de determinadas texturas', 'Derrama ou se suja com frequência']),
      partItem('vestuario', 'Vestuário', ['Dificuldade em vestir ou despir', 'Recusa determinados tecidos', 'Dificuldade com fechos e botões', 'Dificuldade em calçar sapatos']),
      partItem('higiene', 'Higiene pessoal', ['Resistência ao banho', 'Resistência à escovação', 'Resistência a lavar ou cortar cabelo', 'Desfralde não concluído', 'Dificuldade em higiene após uso do banheiro']),
      partItem('sono', 'Sono e descanso', ['Dificuldade para adormecer', 'Despertares noturnos', 'Necessita de rituais extensos', 'Sono agitado']),
      partItem('brincar', 'Brincar', ['Brincar pouco variado', 'Dificuldade em brincadeiras de faz de conta', 'Prefere brincar sozinho', 'Evita parquinho ou brinquedos de movimento', 'Dificuldade em brincadeiras com regras']),
      partItem('escola', 'Participação escolar', ['Dificuldade em permanecer sentado', 'Dificuldade em atividades de mesa', 'Dificuldade na escrita', 'Desorganiza-se no recreio', 'Dificuldade em seguir a rotina da turma']),
      partItem('social', 'Interação social', ['Dificuldade em iniciar interação', 'Dificuldade em brincar com pares', 'Dificuldade em esperar a vez', 'Reações intensas em grupo']),
      partItem('familia', 'Rotina e participação familiar', ['Dificuldade em passeios e ambientes públicos', 'Dificuldade em transições', 'Rotina organizada em função das reações sensoriais']),
    ],
  },
  instrumentos: {
    key: 'instrumentos', label: 'Instrumentos padronizados', short: 'Instrumentos',
    groups: [{
      key: 'instrumentos', label: 'Instrumentos aplicados', fields: [
        { key: 'instrumentos.lista', label: 'Instrumentos', type: 'instruments' },
        { key: 'instrumentos.nao_aplicado', label: 'Nenhum instrumento padronizado aplicado nesta avaliação', type: 'checkbox' },
      ],
    }],
  },
  observacoes: {
    key: 'observacoes', label: 'Observações clínicas', short: 'Observações',
    groups: [{
      key: 'observacoes', label: 'Observações clínicas', fields: [
        { key: 'observacoes.engajamento', label: 'Engajamento, interação e comportamento durante a avaliação', type: 'text', important: true },
        { key: 'observacoes.potencialidades', label: 'Potencialidades da criança', type: 'text', important: true },
        { key: 'observacoes.livre', label: 'Observações livres (pode escrever em linguagem simples)', type: 'text', rewrite: true,
          placeholder: 'Escreva do seu jeito. Depois use "Transformar em texto técnico" para gerar uma versão técnica para sua aprovação.' },
        { key: 'observacoes.tecnico', label: 'Versão técnica aprovada das observações', type: 'text' },
        { key: 'observacoes.orientacoes', label: 'Orientações à família e à escola', type: 'text' },
        { key: 'observacoes.encaminhamentos', label: 'Encaminhamentos sugeridos', type: 'text' },
      ],
    }],
  },
  periodo: {
    key: 'periodo', label: 'Período e atendimentos', short: 'Período',
    groups: [{
      key: 'periodo', label: 'Período avaliado', fields: [
        { key: 'periodo.inicio', label: 'Início do período', type: 'date', important: true },
        { key: 'periodo.fim', label: 'Fim do período', type: 'date', important: true },
        { key: 'periodo.frequencia', label: 'Frequência dos atendimentos no período', type: 'line' },
        { key: 'periodo.faltas', label: 'Faltas, interrupções ou intercorrências', type: 'text' },
        { key: 'periodo.sessoes', label: 'Registros de atendimento do período', type: 'attendances' },
        { key: 'periodo.abordagem', label: 'Abordagem e estratégias utilizadas no período', type: 'text', important: true },
      ],
    }],
  },
  objetivos: {
    key: 'objetivos', label: 'Objetivos terapêuticos', short: 'Objetivos',
    groups: [{
      key: 'objetivos', label: 'Andamento dos objetivos', fields: [
        { key: 'objetivos.progresso', label: 'Andamento de cada objetivo', type: 'goals' },
        { key: 'objetivos.obs', label: 'Observações sobre os objetivos', type: 'text' },
      ],
    }],
  },
  evolucao: {
    key: 'evolucao', label: 'Evolução no período', short: 'Evolução',
    groups: [{
      key: 'evolucao', label: 'Evolução', fields: [
        { key: 'evolucao.conquistas', label: 'Conquistas e habilidades desenvolvidas', type: 'text', important: true },
        { key: 'evolucao.persistentes', label: 'Dificuldades persistentes', type: 'text', important: true },
        { key: 'evolucao.novas', label: 'Novas dificuldades observadas ou relatadas', type: 'text' },
        { key: 'evolucao.participacao', label: 'Mudanças na participação ocupacional', type: 'text' },
        { key: 'evolucao.familia_escola', label: 'Relatos da família e da escola no período', type: 'text' },
        { key: 'evolucao.fonte', label: 'Fonte das informações', type: 'sources' },
      ],
    }],
  },
  complemento: {
    key: 'complemento', label: 'Complementação da terapeuta', short: 'Complementação',
    groups: [{
      key: 'complemento', label: 'Informações complementares (não constam nos documentos importados)', fields: [
        { key: 'complemento.adicionais', label: 'Informações adicionais sobre a criança', type: 'text', important: true,
          placeholder: 'Dados que você conhece e que não aparecem nos documentos.' },
        { key: 'complemento.observacoes', label: 'Observações clínicas atuais', type: 'text', important: true },
        { key: 'complemento.evolucao', label: 'Evoluções percebidas durante os atendimentos', type: 'text' },
        { key: 'complemento.familia', label: 'Informações fornecidas pela família', type: 'text' },
        { key: 'complemento.comportamento', label: 'Aspectos comportamentais e funcionais', type: 'text' },
        { key: 'complemento.escola', label: 'Informações da escola ou de outros profissionais', type: 'text' },
        { key: 'complemento.esclarecimentos', label: 'Esclarecimentos sobre pontos das avaliações (divergências, dúvidas)', type: 'text',
          placeholder: 'Ex.: a diferença na alimentação entre 2023 e 2024 se deve à introdução de nova rotina; a informação correta é…' },
        { key: 'complemento.livre', label: 'Anotações livres (pode escrever em linguagem simples)', type: 'text', rewrite: true },
        { key: 'complemento.fonte', label: 'Fonte das informações complementares', type: 'sources' },
      ],
    }],
  },
};

export const STEP_ORDER = ['periodo', 'contexto', 'sensorial', 'motor', 'participacao', 'instrumentos', 'objetivos', 'evolucao', 'observacoes', 'complemento'];

export const DEFAULT_STEPS = {
  avaliacao_inicial: ['contexto', 'sensorial', 'motor', 'participacao', 'instrumentos', 'observacoes'],
  reavaliacao: ['periodo', 'contexto', 'sensorial', 'motor', 'participacao', 'instrumentos', 'objetivos', 'observacoes'],
  evolucao: ['periodo', 'objetivos', 'evolucao', 'observacoes'],
  outro: ['contexto', 'observacoes'],
};

export const INSTRUMENT_PRESETS = [
  'Perfil Sensorial 2 (Dunn)', 'SPM-2 – Sensory Processing Measure', 'EASI – Evaluation in Ayres Sensory Integration',
  'SIPT – Sensory Integration and Praxis Tests', 'Observações clínicas estruturadas', 'PEDI / PEDI-CAT', 'Denver II', 'Outro',
];

// ---------- utilidades ----------

export function allFields(steps = STEP_ORDER) {
  const out = [];
  for (const s of steps) for (const g of STEPS[s]?.groups || []) for (const f of g.fields) out.push({ ...f, step: s, group: g.key, groupLabel: g.label });
  return out;
}

export function fieldByKey(key) {
  for (const s of STEP_ORDER) for (const g of STEPS[s].groups) for (const f of g.fields) if (f.key === key) return { ...f, step: s, group: g, groupLabel: g.label };
  return null;
}

export const isEmpty = (v) => v == null || v === '' || (Array.isArray(v) && v.length === 0);

// Visibilidade condicional: campos de detalhe só aparecem quando o grupo foi avaliado.
export function groupState(group, values) {
  if (!group.statusKey) return 'evaluated';
  const st = values[group.statusKey];
  if (!st || st === 'Não avaliado') return 'not_evaluated';
  if (st === 'Sem alterações observadas' || st === 'Adequado para a faixa etária' || st === 'Independente para a idade') return 'evaluated_ok';
  return 'altered';
}

export function fieldVisible(field, group, values) {
  if (!field.showIf) return true;
  const st = groupState(group, values);
  if (field.showIf === 'evaluated') return st !== 'not_evaluated';
  if (field.showIf === 'altered') return st === 'altered';
  return true;
}

// Progresso de uma etapa: grupos com situação definida + campos importantes visíveis preenchidos.
export function stepProgress(stepKey, values) {
  const step = STEPS[stepKey];
  if (!step) return { done: 0, total: 0, pct: 0 };
  let done = 0, total = 0;
  for (const g of step.groups) {
    for (const f of g.fields) {
      if (!f.important || !fieldVisible(f, g, values)) continue;
      if (f.type === 'sources' && groupState(g, values) === 'not_evaluated') continue;
      total++;
      if (!isEmpty(values[f.key])) done++;
    }
  }
  if (stepKey === 'instrumentos') { total = 1; done = (values['instrumentos.lista']?.length || values['instrumentos.nao_aplicado']) ? 1 : 0; }
  return { done, total, pct: total ? Math.round((done / total) * 100) : 100 };
}

// Catálogo resumido dos campos para a IA (chaves válidas para propostas).
export function fieldCatalog(steps) {
  return allFields(steps)
    .filter((f) => ['text', 'chips', 'select', 'sources', 'line'].includes(f.type))
    .map((f) => ({ key: f.key, label: `${f.groupLabel} › ${f.label}`, type: f.type, options: f.options || (f.type === 'sources' ? SOURCES.map((s) => s.v) : undefined) }));
}

// Converte as respostas em texto legível e organizado por domínio (para IA e revisões).
export function assessmentToText(values, steps, ctx = {}) {
  const lines = [];
  for (const sk of steps) {
    const step = STEPS[sk];
    if (!step) continue;
    lines.push(`\n## ${step.label}`);
    let any = false;
    for (const g of step.groups) {
      const st = groupState(g, values);
      const gl = [];
      if (g.statusKey && st === 'not_evaluated') { lines.push(`### ${g.label}: NÃO AVALIADO`); any = true; continue; }
      for (const f of g.fields) {
        if (!fieldVisible(f, g, values)) continue;
        const v = values[f.key];
        if (f.type === 'instruments') {
          for (const it of v || []) {
            gl.push(`- Instrumento: ${it.nome || '(sem nome)'} | aplicado em ${it.data || 'data não informada'} | respondente: ${it.respondente || 'não informado'}\n  Resultados registrados pela terapeuta: ${it.resultados || '(não informados)'}${it.interpretacao ? `\n  Interpretação da terapeuta: ${it.interpretacao}` : ''}`);
          }
          continue;
        }
        if (f.type === 'attendances') {
          for (const a of ctx.attendances || []) gl.push(`- Atendimento ${a.session_date}: ${a.summary}`);
          continue;
        }
        if (f.type === 'goals') {
          for (const gp of v || []) gl.push(`- Objetivo (${gp.term || 'prazo não informado'}): ${gp.text} → andamento: ${gp.status || 'não informado'}${gp.obs ? `; ${gp.obs}` : ''}`);
          continue;
        }
        if (isEmpty(v)) continue;
        if (f.type === 'checkbox') { if (v) gl.push(`- ${f.label}`); continue; }
        const val = f.type === 'sources' ? v.map(sourceLabel).join(', ') : Array.isArray(v) ? v.join('; ') : String(v);
        gl.push(`- ${f.label}: ${val}`);
      }
      if (gl.length) { lines.push(`### ${g.label}`); lines.push(...gl); any = true; }
    }
    if (!any) lines.push('(nenhuma informação registrada nesta etapa)');
  }
  return lines.join('\n').trim();
}

export function ageAt(birth, at = new Date()) {
  if (!birth) return null;
  const b = new Date(`${birth}T12:00:00`);
  const d = typeof at === 'string' ? new Date(`${at}T12:00:00`) : at;
  if (isNaN(b) || isNaN(d) || d < b) return null;
  let y = d.getFullYear() - b.getFullYear();
  let m = d.getMonth() - b.getMonth();
  if (d.getDate() < b.getDate()) m--;
  if (m < 0) { y--; m += 12; }
  return { years: y, months: m, text: `${y} ${y === 1 ? 'ano' : 'anos'}${m ? ` e ${m} ${m === 1 ? 'mês' : 'meses'}` : ''}` };
}
