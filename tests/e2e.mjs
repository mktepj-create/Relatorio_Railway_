// Teste ponta a ponta pela API (requer servidor rodando com AI_PROVIDER=mock e um banco vazio).
// Uso: BASE=http://localhost:3101 FIXTURES=/caminho node tests/e2e.mjs
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import pg from 'pg';

const BASE = process.env.BASE || 'http://localhost:3101';
const FIX = process.env.FIXTURES || path.join(process.cwd(), 'tests', 'fixtures');
let cookie = '';
let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.stack?.split('\n').slice(0, 3).join('\n    ')}`); process.exitCode = 1; throw e; }
};

async function api(method, url, body, { raw = false, headers = {}, noCsrf = false, form } = {}) {
  const h = { ...headers, ...(cookie ? { cookie } : {}) };
  if (!noCsrf) h['X-Requested-With'] = 'to-app';
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  if (raw) return res;
  const txt = await res.text();
  let json; try { json = JSON.parse(txt); } catch { json = txt; }
  return { status: res.status, body: json };
}
const ok = (r, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body).slice(0, 400)); return r.body; };

async function sse(url, body) {
  const res = await api('POST', url, body, { raw: true });
  assert.equal(res.status, 200);
  const text = await res.text();
  const events = text.split('\n\n').filter((b) => b.startsWith('event:')).map((b) => {
    const ev = b.match(/^event: (.+)$/m)[1];
    const data = JSON.parse(b.match(/^data: (.+)$/m)[1]);
    return { ev, data };
  });
  return events;
}

const uploadForm = (file, fields = {}, mime) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', new Blob([fs.readFileSync(file)], { type: mime }), path.basename(file));
  return fd;
};

async function waitTemplate(id) {
  for (let i = 0; i < 60; i++) {
    const t = ok(await api('GET', `/api/templates/${id}`));
    if (t.status !== 'processando') return t;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('modelo não processou');
}

console.log('E2E — plataforma de relatórios de TO');

const S = {};

await step('CSRF: escrita sem cabeçalho é bloqueada', async () => {
  const r = await api('POST', '/api/auth/login', { email: 'x@x.com', password: 'y' }, { noCsrf: true });
  assert.equal(r.status, 403);
});

await step('Configuração inicial exige código correto', async () => {
  const bad = await api('POST', '/api/auth/setup', { code: 'errado', name: 'Maria Terapeuta', email: 'maria@clinica.com', password: 'senhaSegura123' });
  assert.equal(bad.status, 403);
  const r = ok(await api('POST', '/api/auth/setup', { code: 'dev', name: 'Maria Terapeuta', email: 'maria@clinica.com', password: 'senhaSegura123' }));
  assert.equal(r.user.role, 'admin');
  const again = await api('POST', '/api/auth/setup', { code: 'dev', name: 'Xavier', email: 'x@clinica.com', password: 'senhaSegura123' });
  assert.equal(again.status, 409);
});

await step('Login: senha errada recusada, sessão criada com senha certa', async () => {
  ok(await api('POST', '/api/auth/logout', {}));
  assert.equal((await api('GET', '/api/patients')).status, 401);
  assert.equal((await api('POST', '/api/auth/login', { email: 'maria@clinica.com', password: 'errada12345' })).status, 401);
  ok(await api('POST', '/api/auth/login', { email: 'maria@clinica.com', password: 'senhaSegura123' }));
  assert.equal(ok(await api('GET', '/api/auth/status')).user.email, 'maria@clinica.com');
});

await step('Configurações: perfil profissional e assinatura', async () => {
  const s = ok(await api('PUT', '/api/system/settings', { profile: { name: 'Maria Terapeuta', council: 'CREFITO-3', councilNumber: '12345-TO', city: 'Campinas' }, ai: { childReference: 'primeiro_nome' } }));
  assert.equal(s.profile.city, 'Campinas');
  const s2 = ok(await api('POST', '/api/system/settings/signature', undefined, { form: uploadForm(path.join(FIX, 'logo.png'), {}, 'image/png') }));
  assert.ok(s2.document.signatureFileId);
});

await step('Cadastro de criança, idade automática, edição e busca', async () => {
  const p = ok(await api('POST', '/api/patients', { name: 'Lucas Andrade Souza', birthDate: '2019-05-20', guardians: [{ name: 'Carla Andrade', relation: 'mãe', phone: '' }], diagnosis: 'TEA nível 1 (laudo neuropediátrico)', startDate: '2026-01-10', frequency: '2x por semana', school: 'Escola Arco-Íris' }), 201);
  assert.match(p.age, /anos/);
  S.patient = p;
  const bad = await api('POST', '/api/patients', { name: '' });
  assert.equal(bad.status, 400);
  const e = ok(await api('PUT', `/api/patients/${p.id}`, { ...p, notes: 'Prefere ser chamado de Lu', version: p.version }));
  assert.equal(e.notes, 'Prefere ser chamado de Lu');
  const stale = await api('PUT', `/api/patients/${p.id}`, { ...p, version: p.version });
  assert.equal(stale.status, 409);
  const found = ok(await api('GET', '/api/patients?q=lucas'));
  assert.equal(found.length, 1);
  assert.equal(ok(await api('GET', '/api/patients?q=carla')).length, 1);
  assert.equal(ok(await api('GET', '/api/patients?q=inexistente')).length, 0);
  S.patient = e;
});

await step('Dados clínicos ficam criptografados no banco', async () => {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const r = await c.query('SELECT data FROM patients LIMIT 1');
  await c.end();
  assert.ok(!r.rows[0].data.toString('latin1').includes('Lucas'));
});

await step('Modelo Word: análise de estrutura e captura de formatação', async () => {
  const t0 = ok(await api('POST', '/api/templates', undefined, { form: uploadForm(path.join(FIX, 'modelo_avaliacao.docx'), { kind: 'avaliacao_inicial', name: 'Avaliação inicial – padrão' }, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') }), 201);
  assert.equal(t0.status, 'processando');
  const t = await waitTemplate(t0.id);
  assert.equal(t.status, 'pronto', t.error);
  assert.ok(t.structure.sections.length >= 7);
  assert.equal(t.formatting.unmatched.length, 0, `não localizados: ${t.formatting.unmatched}`);
  assert.ok(t.formatting.bodyIndex != null && t.formatting.titleIndex != null);
  assert.ok(t.headerFooter.some((h) => h.hasImage));
  S.template = t;
});

await step('Modelo PDF: leitura de texto, cabeçalho/rodapé e fonte', async () => {
  const t0 = ok(await api('POST', '/api/templates', undefined, { form: uploadForm(path.join(FIX, 'modelo_avaliacao.pdf'), { kind: 'evolucao' }, 'application/pdf') }), 201);
  const t = await waitTemplate(t0.id);
  assert.equal(t.status, 'pronto', t.error);
  assert.ok(t.structure.sections.length >= 5);
  assert.ok(t.fonts.default);
  S.pdfTemplate = t;
});

await step('Edição da estrutura do modelo recalcula a formatação', async () => {
  const secs = S.template.structure.sections.map((s) => (s.key.startsWith('7') ? { ...s, required: false } : s));
  const t = ok(await api('PUT', `/api/templates/${S.template.id}`, { sections: secs, is_default: true }));
  assert.equal(t.is_default, true);
  assert.ok(t.formatting.matched);
});

await step('Arquivo inválido é recusado com mensagem clara', async () => {
  fs.writeFileSync('/tmp/x.txt', 'texto');
  const r = await api('POST', '/api/templates', undefined, { form: uploadForm('/tmp/x.txt', {}, 'text/plain') });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /PDF ou Word/);
});

await step('Novo relatório usa o modelo padrão do tipo', async () => {
  const r = ok(await api('POST', '/api/reports', { patient_id: S.patient.id, kind: 'avaliacao_inicial', assessment_date: '2026-03-02' }), 201);
  assert.equal(r.template_id, S.template.id);
  assert.deepEqual(r.steps, ['contexto', 'sensorial', 'motor', 'participacao', 'instrumentos', 'observacoes']);
  S.report = r;
});

await step('Salvamento automático do formulário e lacunas', async () => {
  const r = ok(await api('PATCH', `/api/reports/${S.report.id}/values`, { set: {
    'contexto.queixa': 'Lucas chora no banho e recusa roupas com etiqueta; mãe relata dificuldade no parquinho.',
    'contexto.fonte': ['resp'], 'sensorial.tatil.status': 'Alterações observadas', 'sensorial.tatil.padroes': ['Hiperresponsividade'],
    'sensorial.tatil.descricao': 'Retirou as mãos da massinha e pediu para limpar.', 'sensorial.tatil.fonte': ['obs', 'resp'],
    'motor.ideacao.nivel': 'Dificuldade moderada', 'participacao.alimentacao.desempenho': 'Realiza com supervisão',
    'instrumentos.lista': [{ nome: 'Perfil Sensorial 2 (Dunn)', data: '2026-02-20', respondente: 'mãe', resultados: 'Sensibilidade: muito mais que os outros', interpretacao: '' }],
  }, progress: 40 }));
  assert.ok(r.missing.length > 0);
  const full = ok(await api('GET', `/api/reports/${S.report.id}`));
  assert.equal(full.values['sensorial.tatil.status'], 'Alterações observadas');
  assert.ok(full.missing.some((m) => /não avaliados/.test(m.label)));
  ok(await api('PATCH', `/api/reports/${S.report.id}/values`, { set: { 'contexto.queixa': '' } }));
  assert.equal(ok(await api('GET', `/api/reports/${S.report.id}`)).values['contexto.queixa'], undefined);
  ok(await api('PATCH', `/api/reports/${S.report.id}/values`, { set: { 'contexto.queixa': 'Recusa roupas com etiqueta e chora no banho.' } }));
});

await step('Conversa com a IA: sugestões validadas e aplicadas só com confirmação', async () => {
  const r = ok(await api('POST', `/api/reports/${S.report.id}/chat`, { message: 'Lucas teve dificuldade no balanço, ficou inseguro quando os pés saíram do chão e buscou muito empurrar e puxar.' }));
  const props = r.assistant.proposals;
  assert.equal(props.length, 2, 'campo inexistente deve ser filtrado');
  let rep = ok(await api('GET', `/api/reports/${S.report.id}`));
  assert.equal(rep.values['sensorial.vestibular.descricao'], undefined, 'nada é aplicado sem confirmação');
  const a1 = ok(await api('POST', `/api/reports/${S.report.id}/chat/${r.assistant.id}/proposals/${props[0].id}`, { action: 'apply', text: `${props[0].text} (editado)` }));
  assert.match(a1.values['sensorial.vestibular.descricao'], /editado/);
  assert.equal(a1.values['sensorial.vestibular.status'], 'Avaliado parcialmente');
  assert.deepEqual(a1.values['sensorial.vestibular.fonte'], ['obs']);
  const a2 = ok(await api('POST', `/api/reports/${S.report.id}/chat/${r.assistant.id}/proposals/${props[1].id}`, { action: 'apply' }));
  assert.ok(a2.values['sensorial.proprioceptivo.comportamentos'].includes('Busca atividades de empurrar, puxar ou apertar'));
  assert.equal((await api('POST', `/api/reports/${S.report.id}/chat/${r.assistant.id}/proposals/${props[1].id}`, { action: 'apply' })).status, 409);
  const hist = ok(await api('GET', `/api/reports/${S.report.id}/chat`));
  assert.equal(hist.length, 2);
  assert.equal(hist[1].proposals[0].state, 'aplicada');
});

await step('Motor de inteligência clínica: análise, confirmação e resposta complementar', async () => {
  const a = ok(await api('POST', `/api/reports/${S.report.id}/analyze`, {}));
  assert.ok(a.result.findings.length);
  const c = ok(await api('POST', `/api/reports/${S.report.id}/analysis/relation`, { relation_id: 'r1', decision: 'confirmar' }));
  assert.deepEqual(c.confirmed, ['r1']);
  const ans = ok(await api('POST', `/api/reports/${S.report.id}/analysis/answer`, { question_id: 'q1', question: 'Escadas?', answer: 'Sobe escadas segurando no corrimão, com medo.', target_field: 'sensorial.vestibular.exemplos', source: 'resp' }));
  assert.match(ans.values['sensorial.vestibular.exemplos'], /corrimão/);
  assert.ok(ans.values['sensorial.vestibular.fonte'].includes('resp'));
});

await step('Observações livres → texto técnico (proposta)', async () => {
  const r = ok(await api('POST', `/api/reports/${S.report.id}/rewrite`, { mode: 'technical', text: 'o Lucas ficou bem agitado hoje' }));
  assert.match(r.text, /Versão técnica/);
  assert.ok(!r.text.includes('[CRIANÇA]'));
});

await step('Geração do relatório em tempo real seguindo o modelo', async () => {
  const events = await sse(`/api/reports/${S.report.id}/generate`, {});
  const done = events.find((e) => e.ev === 'done');
  assert.ok(done, JSON.stringify(events.filter((e) => e.ev === 'error')));
  assert.ok(events.some((e) => e.ev === 'delta'));
  const secs = done.data.content.sections;
  assert.equal(secs.length, S.template.structure.sections.filter((s) => s.type !== 'assinatura').length);
  const ident = secs.find((s) => s.type === 'identificacao');
  assert.match(ident.content, /^Nome: Lucas Andrade Souza/m);
  assert.match(ident.content, /02\/03\/2026/);
  const txt = secs.find((s) => s.type === 'texto').content;
  assert.match(txt, /^Lucas apresentou/);
  assert.match(txt, /a mãe, a rotina/i);
  assert.ok(!JSON.stringify(secs).includes('[CRIANÇA]'));
  assert.ok(done.data.content.pending.length >= 1);
  S.content = done.data;
});

await step('Edição direta, controle de concorrência e versões', async () => {
  const secs = S.content.content.sections.map((s, i) => (i === 2 ? { ...s, content: `${s.content}\n\nParágrafo acrescentado pela terapeuta.` } : s));
  const r = ok(await api('PUT', `/api/reports/${S.report.id}/content`, { content_version: S.content.content_version, sections: secs, snapshot: 'Ajustes manuais' }));
  const stale = await api('PUT', `/api/reports/${S.report.id}/content`, { content_version: S.content.content_version, sections: secs });
  assert.equal(stale.status, 409);
  const vers = ok(await api('GET', `/api/reports/${S.report.id}/versions`));
  assert.equal(vers.length, 2);
  const restored = ok(await api('POST', `/api/reports/${S.report.id}/versions/1/restore`, {}));
  assert.ok(!restored.content.sections[2].content.includes('acrescentado'));
  S.contentVersion = restored.content_version;
  assert.ok(r.content_version);
});

await step('Revisão inteligente: alertas, correção aplicada e ignorada', async () => {
  const r = ok(await api('POST', `/api/reports/${S.report.id}/review`, {}));
  assert.equal(r.status, 'em_revisao');
  const iss = r.review.issues;
  assert.ok(iss.some((i) => i.origin === 'ia'));
  assert.ok(iss.some((i) => i.origin === 'geracao'));
  const withRep = iss.find((i) => i.replacement);
  const ap = ok(await api('POST', `/api/reports/${S.report.id}/review/${withRep.id}`, { action: 'apply' }));
  assert.ok(JSON.stringify(ap.content).includes('(revisado)'));
  const other = iss.find((i) => i.id !== withRep.id);
  ok(await api('POST', `/api/reports/${S.report.id}/review/${other.id}`, { action: 'ignore' }));
});

await step('Aprovação exige confirmação dos alertas e bloqueia edição', async () => {
  const r1 = await api('POST', `/api/reports/${S.report.id}/approve`, {});
  assert.equal(r1.status, 428);
  const r2 = ok(await api('POST', `/api/reports/${S.report.id}/approve`, { acknowledge: true }));
  assert.equal(r2.status, 'aprovado');
  const ed = await api('PATCH', `/api/reports/${S.report.id}/values`, { set: { 'contexto.queixa': 'x' } });
  assert.equal(ed.status, 409);
});

await step('Exportação Word mantém cabeçalho, rodapé, logotipo e formatação do modelo', async () => {
  const res = await api('GET', `/api/reports/${S.report.id}/export/docx`, undefined, { raw: true });
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync('/tmp/relatorio_exportado.docx', buf);
  const zip = await JSZip.loadAsync(buf);
  const docXml = await zip.file('word/document.xml').async('string');
  assert.ok(docXml.includes('RELATÓRIO DE AVALIAÇÃO DE TERAPIA OCUPACIONAL'));
  assert.ok(docXml.includes('4. AVALIAÇÃO DO PROCESSAMENTO SENSORIAL'));
  assert.ok(docXml.includes('Lucas apresentou'));
  assert.ok(!docXml.includes('Pedro foi encaminhado'), 'texto do modelo não pode vazar');
  assert.ok(!docXml.includes('RASCUNHO'));
  assert.ok(docXml.includes('2E7D6E'), 'cor dos títulos do modelo');
  assert.ok(docXml.includes('CREFITO-3 12345-TO'));
  const files = Object.keys(zip.files);
  assert.ok(files.some((f) => /word\/header\d*\.xml/.test(f)));
  assert.ok(files.some((f) => f.startsWith('word/media/to_img_')), 'imagem da assinatura');
});

await step('Exportação PDF e prévia fiel por página', async () => {
  const res = await api('GET', `/api/reports/${S.report.id}/export/pdf`, undefined, { raw: true });
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync('/tmp/relatorio_exportado.pdf', buf);
  assert.equal(buf.subarray(0, 4).toString(), '%PDF');
  const prev = ok(await api('GET', `/api/reports/${S.report.id}/preview`));
  assert.ok(prev.pages.length >= 2);
  assert.ok(prev.pages[0].startsWith('data:image/png;base64,'));
});

await step('Reabrir relatório aprovado preserva a versão aprovada', async () => {
  const r = ok(await api('POST', `/api/reports/${S.report.id}/reopen`, {}));
  assert.equal(r.status, 'rascunho');
  const vers = ok(await api('GET', `/api/reports/${S.report.id}/versions`));
  assert.ok(vers.some((v) => v.reason === 'Versão aprovada'));
  ok(await api('POST', `/api/reports/${S.report.id}/approve`, { acknowledge: true }));
});

await step('Atendimentos: registrar, editar, organizar anotação', async () => {
  const a = ok(await api('POST', `/api/patients/${S.patient.id}/attendances`, { session_date: '2026-04-10', activities: 'Plataforma suspensa, circuito', observations: 'Lucas aceitou o balanço com apoio' }), 201);
  ok(await api('PUT', `/api/attendances/${a.id}`, { session_date: '2026-04-10', activities: 'Plataforma suspensa, circuito de 3 etapas', observations: 'Lucas aceitou o balanço com apoio', achievements: 'Subiu na plataforma sozinho' }));
  ok(await api('POST', `/api/patients/${S.patient.id}/attendances`, { session_date: '2026-05-15', observations: 'Tolerou 2 minutos de balanço' }), 201);
  const list = ok(await api('GET', `/api/patients/${S.patient.id}/attendances`));
  assert.equal(list.length, 2);
  const org = ok(await api('POST', `/api/patients/${S.patient.id}/attendances/organize`, { text: 'Lucas ficou bem hoje no balanço' }));
  assert.ok(org.text.includes('Lucas'));
});

await step('Plano terapêutico: sugestões da IA ficam pendentes até aprovação', async () => {
  const s = ok(await api('POST', `/api/patients/${S.patient.id}/goals/suggest`, { report_id: S.report.id }));
  assert.equal(s.goals.length, 3);
  assert.ok(s.goals.every((g) => g.status === 'sugerido'));
  assert.match(s.goals[0].text, /^Lucas/);
  const g = s.goals[0];
  const up = ok(await api('PUT', `/api/goals/${g.id}`, { ...g, status: 'ativo', version: g.version }));
  assert.equal(up.status, 'ativo');
  ok(await api('DELETE', `/api/goals/${s.goals[2].id}`));
  const all = ok(await api('GET', `/api/patients/${S.patient.id}/goals`));
  assert.equal(all.length, 2);
});

await step('Reavaliação: referência anterior automática, sem transportar dificuldades', async () => {
  const r = ok(await api('POST', '/api/reports', { patient_id: S.patient.id, kind: 'reavaliacao', assessment_date: '2026-09-01' }), 201);
  assert.equal(r.reference_report_id, S.report.id);
  assert.equal(r.values['periodo.inicio'], '2026-03-02');
  assert.equal(r.values['objetivos.progresso'].length, 1);
  assert.equal(r.values['objetivos.progresso'][0].status, '');
  assert.equal(r.values['sensorial.tatil.status'], undefined, 'nada da avaliação anterior é copiado');
  const full = ok(await api('GET', `/api/reports/${r.id}`));
  assert.equal(full.reference.values['sensorial.tatil.status'], 'Alterações observadas');
  ok(await api('PATCH', `/api/reports/${r.id}/values`, { set: { 'sensorial.tatil.status': 'Alterações observadas', 'sensorial.tatil.descricao': 'Tolerou massinha por 5 minutos.' } }));
  const ev = await sse(`/api/reports/${r.id}/generate`, {});
  assert.ok(ev.find((e) => e.ev === 'done'));
  ok(await api('POST', `/api/reports/${r.id}/approve`, { acknowledge: true }));
  S.report2 = r;
});

await step('Comparação inteligente entre dois documentos', async () => {
  const c = ok(await api('POST', `/api/patients/${S.patient.id}/comparisons`, { report_a: S.report2.id, report_b: S.report.id }), 201);
  assert.equal(c.older.id, S.report.id, 'ordena por data');
  assert.ok(c.result.developed.length);
  assert.equal(ok(await api('GET', `/api/patients/${S.patient.id}/comparisons`)).length, 1);
});

await step('Prontuário: linha do tempo e documentos anteriores', async () => {
  const f = ok(await api('POST', `/api/patients/${S.patient.id}/files`, undefined, { form: uploadForm(path.join(FIX, 'modelo_avaliacao.pdf'), { title: 'Laudo neuropediátrico', docDate: '2025-11-03' }, 'application/pdf') }), 201);
  const dl = await api('GET', `/api/files/${f.file_id}`, undefined, { raw: true });
  assert.equal(dl.status, 200);
  // Segurança de uploads: tipo verificado pelo conteúdo, nunca servido como página.
  fs.writeFileSync('/tmp/falso.pdf', 'MZ\x90\x00 executável disfarçado'); fs.writeFileSync('/tmp/pagina.html', '<script>alert(1)</script>');
  assert.equal((await api('POST', `/api/patients/${S.patient.id}/files`, undefined, { form: uploadForm('/tmp/falso.pdf', {}, 'application/pdf') })).status, 400);
  assert.equal((await api('POST', `/api/patients/${S.patient.id}/files`, undefined, { form: uploadForm('/tmp/pagina.html', {}, 'text/html') })).status, 400);
  const inl = await api('GET', `/api/files/${f.file_id}?inline=1`, undefined, { raw: true });
  assert.equal(inl.headers.get('content-type'), 'application/pdf');
  assert.match(inl.headers.get('content-security-policy') || '', /default-src 'none'/);
  const tl = ok(await api('GET', `/api/patients/${S.patient.id}/timeline`));
  for (const t of ['report', 'session', 'goal', 'document', 'comparison']) assert.ok(tl.some((i) => i.type === t), t);
});

await step('Painel principal', async () => {
  const d = ok(await api('GET', '/api/system/dashboard'));
  assert.equal(d.counts.patients, 1);
  assert.equal(d.counts.aprovado, 2);
  assert.ok(d.recent.length >= 2);
  assert.ok(d.upcoming.length >= 1, 'próxima reavaliação calculada');
  assert.ok(d.documents.length >= 1);
});

await step('Isolamento: outro profissional não acessa os prontuários', async () => {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  const bcrypt = (await import('bcryptjs')).default;
  await c.query('INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3)', ['outra@clinica.com', 'Outra', await bcrypt.hash('outraSenha123', 10)]);
  await c.end();
  const mine = cookie;
  cookie = '';
  ok(await api('POST', '/api/auth/login', { email: 'outra@clinica.com', password: 'outraSenha123' }));
  assert.equal((await api('GET', `/api/patients/${S.patient.id}`)).status, 404);
  assert.equal((await api('GET', `/api/reports/${S.report.id}`)).status, 404);
  assert.equal((await api('GET', `/api/reports/${S.report.id}/export/docx`)).status, 404);
  assert.equal(ok(await api('GET', '/api/patients')).length, 0);
  ok(await api('POST', '/api/auth/logout', {}));
  cookie = mine;
});

await step('Backup criptografado: exportar, excluir e restaurar', async () => {
  const res = await api('POST', '/api/system/backup/export', { passphrase: 'senhaDoBackup2026' }, { raw: true });
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 5).toString(), 'TOBK1');
  assert.ok(!buf.toString('latin1').includes('Lucas'));
  fs.writeFileSync('/tmp/backup.tobackup', buf);
  assert.equal((await api('DELETE', `/api/patients/${S.patient.id}`, { confirm: 'nome errado' })).status, 400);
  ok(await api('DELETE', `/api/patients/${S.patient.id}`, { confirm: 'lucas andrade souza' }));
  assert.equal(ok(await api('GET', '/api/patients?status=todos')).length, 0);
  const wrong = await api('POST', '/api/system/backup/import', undefined, { form: uploadForm('/tmp/backup.tobackup', { passphrase: 'senhaErrada123' }, 'application/octet-stream') });
  assert.equal(wrong.status, 400);
  const imp = ok(await api('POST', '/api/system/backup/import', undefined, { form: uploadForm('/tmp/backup.tobackup', { passphrase: 'senhaDoBackup2026' }, 'application/octet-stream') }));
  assert.equal(imp.imported.patients, 1);
  assert.ok(imp.imported.reports >= 2);
  const r = ok(await api('GET', `/api/reports/${S.report2.id}`));
  assert.equal(r.reference_report_id, S.report.id);
  assert.equal(ok(await api('GET', `/api/patients/${S.patient.id}`)).name, 'Lucas Andrade Souza');
});

await step('Backup de uma conta não pode ser importado em outra que colida com seus registros', async () => {
  const mine = cookie;
  cookie = '';
  ok(await api('POST', '/api/auth/login', { email: 'outra@clinica.com', password: 'outraSenha123' }));
  const r = await api('POST', '/api/system/backup/import', undefined, { form: uploadForm('/tmp/backup.tobackup', { passphrase: 'senhaDoBackup2026' }, 'application/octet-stream') });
  assert.equal(r.status, 400);
  assert.equal(ok(await api('GET', '/api/reports')).length, 0);
  ok(await api('POST', '/api/auth/logout', {}));
  cookie = mine;
});

await step('Auditoria registra ações sem conteúdo clínico', async () => {
  const log = ok(await api('GET', '/api/system/audit'));
  for (const a of ['auth.login', 'patient.create', 'report.generate', 'report.approve', 'report.export', 'backup.export', 'patient.delete_permanent']) assert.ok(log.some((l) => l.action === a), a);
  assert.ok(!JSON.stringify(log).includes('Lucas'));
});

await step('Status da IA e uso registrado', async () => {
  const s = ok(await api('GET', '/api/system/ai'));
  assert.ok(s.usage.calls >= 8);
  ok(await api('POST', '/api/system/ai/test', {}));
});

await step('Troca de senha encerra outras sessões', async () => {
  assert.equal((await api('POST', '/api/auth/password', { current: 'errada', next: 'novaSenhaSegura1' })).status, 400);
  ok(await api('POST', '/api/auth/password', { current: 'senhaSegura123', next: 'novaSenhaSegura1' }));
  ok(await api('POST', '/api/auth/logout', {}));
  ok(await api('POST', '/api/auth/login', { email: 'maria@clinica.com', password: 'novaSenhaSegura1' }));
});

await step('Recuperação de acesso com código de uso único (sem e-mail)', async () => {
  assert.equal((await api('POST', '/api/auth/recovery-codes', { current: 'errada' })).status, 400);
  const { codes } = ok(await api('POST', '/api/auth/recovery-codes', { current: 'novaSenhaSegura1' }));
  assert.equal(codes.length, 8);
  assert.match(codes[0], /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(ok(await api('GET', '/api/auth/recovery-codes')).active, 8);
  ok(await api('POST', '/api/auth/logout', {}));
  assert.equal((await api('POST', '/api/auth/recover', { email: 'maria@clinica.com', code: 'AAAA-BBBB-CCCC', next: 'Recuperada-com-codigo-1' })).status, 400);
  assert.equal((await api('POST', '/api/auth/recover', { email: 'maria@clinica.com', code: codes[1], next: '1234567890' })).status, 400, 'senha fraca recusada');
  const r = ok(await api('POST', '/api/auth/recover', { email: 'maria@clinica.com', code: codes[1].toLowerCase().replace(/-/g, ' '), next: 'Recuperada-com-codigo-1' }));
  assert.equal(r.codesLeft, 7);
  assert.equal(ok(await api('GET', '/api/auth/status')).user.email, 'maria@clinica.com');
  ok(await api('POST', '/api/auth/logout', {}));
  assert.equal((await api('POST', '/api/auth/recover', { email: 'maria@clinica.com', code: codes[1], next: 'Outra-senha-longa-22' })).status, 400, 'código reutilizado');
  const pc = new pg.Client({ connectionString: process.env.DATABASE_URL }); await pc.connect(); const rows = (await pc.query('SELECT code_hash FROM recovery_codes')).rows; await pc.end();
  assert.ok(rows.every((x) => !codes.some((c) => x.code_hash.includes(c.replace(/-/g, '')))), 'códigos guardados em texto');
  ok(await api('POST', '/api/auth/login', { email: 'maria@clinica.com', password: 'Recuperada-com-codigo-1' }));
  ok(await api('POST', '/api/auth/password', { current: 'Recuperada-com-codigo-1', next: 'novaSenhaSegura1' }));
});

await step('Privacidade: nenhum nome da criança, responsável ou escola chegou à IA', async () => {
  const lines = fs.readFileSync(process.env.MOCK_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(lines.length >= 8);
  for (const l of lines) {
    if (l.task === 'template.analyze') continue; // o modelo enviado é da própria terapeuta
    for (const name of ['Lucas', 'Andrade', 'Souza', 'Carla', 'Arco-Íris']) assert.ok(!l.text.includes(name), `${l.task} contém ${name}`);
    assert.ok(!l.text.includes('2019-05-20') && !l.text.includes('20/05/2019'), 'data de nascimento não é enviada');
  }
});

console.log(`\n${passed} verificações aprovadas.`);
