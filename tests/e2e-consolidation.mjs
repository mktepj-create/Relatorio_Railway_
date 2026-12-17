// Teste ponta a ponta do relatório consolidado (vários documentos → leitura → consolidação → complementação →
// geração → auditoria → edição → exportação). Servidor com AI_PROVIDER=mock.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import JSZip from 'jszip';

const BASE = process.env.BASE || 'http://localhost:3101';
const FIX = process.env.FIXTURES || path.join(process.cwd(), 'tests', 'fixtures');
let cookie = '';
let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.stack?.split('\n').slice(0, 4).join('\n    ')}`); process.exitCode = 1; throw e; }
};
async function api(method, url, body, { form, raw } = {}) {
  const h = { 'X-Requested-With': 'to-app', ...(cookie ? { cookie } : {}) };
  let payload;
  if (form) payload = form; else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  if (raw) return res;
  const txt = await res.text();
  let json; try { json = JSON.parse(txt); } catch { json = txt; }
  return { status: res.status, body: json };
}
const ok = (r, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body).slice(0, 600)); return r.body; };
const db = async (sql, params) => { const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect(); try { return (await c.query(sql, params)).rows; } finally { await c.end(); } };
const files = (list, fields = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const [name, buf, type] of list) fd.append('files', new Blob([buf], { type }), name);
  return fd;
};
async function waitSources(id) {
  for (let i = 0; i < 160; i++) {
    const r = ok(await api('GET', `/api/reports/${id}/sources`));
    if (!r.sources.some((s) => s.status === 'processando')) return r;
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('leitura não terminou');
}
async function sse(url, body) {
  const res = await api('POST', url, body, { raw: true });
  const text = await res.text();
  if (res.status !== 200) return { status: res.status, body: JSON.parse(text) };
  return { status: 200, events: text.split('\n\n').filter((b) => b.startsWith('event:')).map((b) => ({ ev: b.match(/^event: (.+)$/m)[1], data: JSON.parse(b.match(/^data: (.+)$/m)[1]) })) };
}
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cons-'));
const S = {};

console.log('E2E — relatório consolidado');

await step('Conta, criança e modelo', async () => {
  await db('INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3)', ['consol@clinica.com', 'Rita Moraes', await bcrypt.hash('Girassol-azul-na-janela', 10)]);
  ok(await api('POST', '/api/auth/login', { email: 'consol@clinica.com', password: 'Girassol-azul-na-janela' }));
  S.p = ok(await api('POST', '/api/patients', { name: 'Pedro Exemplo', birthDate: '2019-02-10', guardians: [{ name: 'Ana Exemplo', relation: 'mãe' }] }), 201);
  const fd = new FormData();
  fd.append('kind', 'avaliacao_inicial');
  fd.append('file', new Blob([fs.readFileSync(path.join(FIX, 'modelo_avaliacao.docx'))], { type: DOCX }), 'modelo.docx');
  S.tpl = ok(await api('POST', '/api/templates', undefined, { form: fd }), 201);
  for (let i = 0; i < 60; i++) { const t = ok(await api('GET', `/api/templates/${S.tpl.id}`)); if (t.status === 'pronto') break; await new Promise((r) => setTimeout(r, 200)); }
});

await step('Cria o relatório consolidado com o modelo e a etapa de complementação', async () => {
  S.r = ok(await api('POST', '/api/reports/consolidated', { patient_id: S.p.id, kind: 'avaliacao_inicial' }), 201);
  const r = ok(await api('GET', `/api/reports/${S.r.id}`));
  assert.equal(r.consolidated, true);
  assert.equal(r.template_id, S.tpl.id);
  assert.deepEqual(r.steps, ['complemento']);
  assert.deepEqual(r.sources, []);
  assert.equal((await api('POST', `/api/reports/${S.r.id}/generate`, {})).status, 400, 'não gera sem documentos');
  const again = await api('POST', '/api/reports/consolidated', { patient_id: S.p.id });
  assert.equal(again.status, 200);
  assert.equal(again.body.id, S.r.id, 'um único relatório final por criança');
});

await step('Vários documentos de uma vez: Word, PDF digitalizado, foto e texto', async () => {
  execFileSync('pdftoppm', ['-png', '-r', '150', '-l', '1', path.join(FIX, 'modelo_avaliacao.pdf'), path.join(tmp, 'pg')]);
  const png = fs.readFileSync(path.join(tmp, fs.readdirSync(tmp).find((f) => f.endsWith('.png'))));
  execFileSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', tmp, path.join(tmp, fs.readdirSync(tmp).find((f) => f.endsWith('.png')))], { stdio: 'ignore' });
  const scanned = fs.readFileSync(path.join(tmp, fs.readdirSync(tmp).find((f) => f.endsWith('.pdf'))));
  const reav = 'RELATÓRIO DE REAVALIAÇÃO EM TERAPIA OCUPACIONAL\nNome: Pedro Exemplo\nData de nascimento: 10/02/2019\nData da reavaliação: 20/09/2024\n\n1. PROCESSAMENTO SENSORIAL\nPedro passou a tolerar texturas úmidas após pausa e toque firme nas mãos.\nNo Perfil Sensorial 2, escore 62 no quadrante de sensibilidade, conforme folha de resultados.\n\n2. DESEMPENHO OCUPACIONAL\nA família relata que a alimentação ficou mais variada, sem seletividade importante no momento.\n\n3. CONCLUSÃO\nObserva-se evolução na modulação tátil, com necessidade de continuidade do acompanhamento semanal.';
  const escola = 'RELATÓRIO DA ESCOLA\nAluno: Pedro Exemplo\nData: 05/06/2024\n\n1. PARTICIPAÇÃO\nA professora relata que Pedro evita a areia do parquinho e prefere atividades de mesa durante o recreio.';
  const up = ok(await api('POST', `/api/reports/${S.r.id}/sources`, undefined, { form: files([
    ['avaliacao_2024.docx', fs.readFileSync(path.join(FIX, 'modelo_avaliacao.docx')), DOCX],
    ['avaliacao_escaneada.pdf', scanned, 'application/pdf'],
    ['foto_avaliacao.png', png, 'image/png'],
    ['reavaliacao.txt', Buffer.from(reav), 'text/plain'],
    ['escola.txt', Buffer.from(escola), 'text/plain'],
    ['repetido.txt', Buffer.from(reav), 'text/plain'],
  ]) }), 201);
  assert.equal(up.filter((u) => u.id).length, 5);
  assert.ok(up[5].skipped, 'arquivo idêntico no mesmo envio não entra duas vezes');
  const r = await waitSources(S.r.id);
  S.sources = r.sources;
  for (const s of r.sources) assert.equal(s.status, 'lido', `${s.filename}: ${s.error}`);
  const byName = Object.fromEntries(r.sources.map((s) => [s.filename, s]));
  assert.equal(byName['avaliacao_escaneada.pdf'].method, 'ocr');
  assert.equal(byName['foto_avaliacao.png'].method, 'ocr');
  assert.equal(byName['reavaliacao.txt'].doc_date, '2024-09-20');
  assert.equal(byName['avaliacao_2024.docx'].doc_date, '2024-03-05');
  assert.ok(byName['reavaliacao.txt'].counts.scores >= 1, 'pontuação literal mantida');
  assert.ok(byName['reavaliacao.txt'].warnings.some((w) => /999/.test(w.text)), 'pontuação que não está no documento é descartada e avisada');
  assert.ok(byName['reavaliacao.txt'].warnings.some((w) => /sem citação/.test(w.text)), 'informação sem citação conferida fica de fora');
  assert.ok(r.sources.every((s) => s.coverage >= 60), JSON.stringify(r.sources.map((s) => [s.filename, s.coverage])));
  // Ordem cronológica.
  const dated = r.sources.filter((s) => s.doc_date).map((s) => s.doc_date);
  assert.deepEqual(dated, [...dated].sort());
});

await step('Leitura detalhada: texto original preservado e cada informação com trecho do original', async () => {
  const s = S.sources.find((x) => x.filename === 'reavaliacao.txt');
  const d = ok(await api('GET', `/api/reports/${S.r.id}/sources/${s.id}`));
  assert.ok(d.lines.join('\n').includes('Pedro passou a tolerar texturas úmidas após pausa e toque firme nas mãos.'), 'texto original intacto');
  const verified = d.extraction.items.filter((i) => i.verified);
  assert.ok(verified.length >= 4);
  assert.ok(verified.every((i) => d.lines.join(' ').replace(/\s+/g, ' ').includes(i.quote.replace(/\s+/g, ' '))), 'trechos com nomes reais na exibição');
  assert.ok(d.extraction.items.some((i) => !i.verified && /não existe/.test(i.quote)));
  assert.ok(!JSON.stringify(d.extraction).includes('[CRIANÇA]'), 'marcadores trocados pelo nome na tela');
  const docx = S.sources.find((x) => x.filename === 'avaliacao_2024.docx');
  const d2 = ok(await api('GET', `/api/reports/${S.r.id}/sources/${docx.id}`));
  const resp = d2.extraction.items.find((i) => /Responsáveis/.test(i.quote));
  assert.ok(resp && resp.statement.includes('Ana Exemplo') && !resp.statement.includes('Pedro'), `mãe com o mesmo sobrenome da criança: ${resp?.statement}`);
});

await step('Documentos originais ficam no prontuário', async () => {
  const docs = ok(await api('GET', `/api/patients/${S.p.id}/files`));
  for (const n of ['avaliacao_2024.docx', 'avaliacao_escaneada.pdf', 'foto_avaliacao.png', 'reavaliacao.txt', 'escola.txt']) assert.ok(docs.some((d) => d.filename === n), n);
});

await step('Privacidade: nomes e nascimento não chegam à IA na leitura', async () => {
  const lines = fs.readFileSync(process.env.MOCK_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.task === 'source.read');
  assert.ok(lines.length >= 5);
  for (const l of lines) for (const n of ['Pedro', 'Ana Exemplo', '10/02/2019']) assert.ok(!new RegExp(`(?<![\\p{L}])${n}(?![\\p{L}])`, 'u').test(l.text), `leitura enviou ${n}`);
});

await step('Geração bloqueada antes da consolidação; consolidação cruza todos os documentos', async () => {
  const g = await sse(`/api/reports/${S.r.id}/generate`, {});
  assert.equal(g.status, 409);
  const c = ok(await api('POST', `/api/reports/${S.r.id}/consolidate`)).consolidation;
  assert.equal(c.doc_map.length, 5);
  assert.ok(c.result.timeline.length === 5);
  assert.ok(c.result.divergences.length >= 1);
  assert.ok(c.result.essential.length >= 1);
  assert.ok(c.result.themes[0].evidence.every((e) => !e.startsWith('D99')), 'códigos inexistentes removidos');
  const r = ok(await api('GET', `/api/reports/${S.r.id}`));
  assert.equal(r.consolidation_stale, false);
});

await step('Complementação da terapeuta fica separada dos documentos', async () => {
  const r = ok(await api('PATCH', `/api/reports/${S.r.id}/values`, { set: {
    'complemento.adicionais': 'Iniciou natação adaptada em outubro, com boa adesão.',
    'complemento.esclarecimentos': 'A seletividade alimentar diminuiu após a introdução da rotina de refeições em família.',
  } }));
  assert.ok(r.version);
});

await step('Relatório único gerado seguindo o modelo, com documentos, consolidação e complementação', async () => {
  const g = await sse(`/api/reports/${S.r.id}/generate`, {});
  assert.equal(g.status, 200, JSON.stringify(g.body));
  const done = g.events.find((e) => e.ev === 'done');
  assert.ok(done, JSON.stringify(g.events.filter((e) => e.ev === 'error')));
  const keys = done.data.content.sections.map((s) => s.key);
  const tpl = ok(await api('GET', `/api/templates/${S.tpl.id}`));
  for (const s of tpl.structure.sections.filter((x) => x.type !== 'assinatura')) assert.ok(keys.includes(s.key), `seção do modelo: ${s.title}`);
  assert.ok(!JSON.stringify(done.data.content).includes('[CRIANÇA]'));
  const gen = fs.readFileSync(process.env.MOCK_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.task === 'report.generate').pop();
  assert.ok(/RELATÓRIO ÚNICO/.test(gen.text));
  for (const d of ['D1', 'D2', 'D3', 'D4', 'D5']) assert.ok(gen.text.includes(`## ${d} —`), `documento ${d} no contexto`);
  assert.ok(gen.text.includes('INFORMAÇÕES ESSENCIAIS'));
  assert.ok(gen.text.includes('Complementação da terapeuta') && gen.text.includes('natação adaptada'));
  assert.ok(!/(?<![\p{L}])Pedro(?![\p{L}])/u.test(gen.text) && !gen.text.includes('10/02/2019'), 'sem nome nem nascimento na geração');
  S.content = done.data.content; S.cv = done.data.content_version;
});

await step('Editor: edição integral (texto, títulos, nova seção, exclusão e reordenação) é salva', async () => {
  const secs = S.content.sections.map((s) => ({ ...s }));
  secs[1].content = 'Texto reescrito pela terapeuta. Escore 87 no instrumento X.';
  secs[1].title = 'Título alterado';
  const removed = secs.splice(2, 1)[0];
  secs.push({ key: 'observacoes_extras', title: 'Observações extras', level: 1, type: 'texto', content: 'Seção criada pela terapeuta.' });
  [secs[0], secs[1]] = [secs[1], secs[0]];
  const r = ok(await api('PUT', `/api/reports/${S.r.id}/content`, { content_version: S.cv, title: 'RELATÓRIO FINAL', sections: secs, snapshot: 'Edição da terapeuta' }));
  const back = ok(await api('GET', `/api/reports/${S.r.id}`));
  assert.equal(back.content.title, 'RELATÓRIO FINAL');
  assert.equal(back.content.sections[0].title, 'Título alterado');
  assert.ok(!back.content.sections.some((s) => s.key === removed.key));
  assert.equal(back.content.sections.at(-1).content, 'Seção criada pela terapeuta.');
  S.cv = r.content_version;
  const stale = await api('PUT', `/api/reports/${S.r.id}/content`, { content_version: S.cv - 1, sections: secs });
  assert.equal(stale.status, 409, 'versão antiga não sobrescreve a edição');
});

await step('IA no trecho: proposta separada, nada é sobrescrito sem aceitar', async () => {
  const before = ok(await api('GET', `/api/reports/${S.r.id}`)).content;
  const out = ok(await api('POST', `/api/reports/${S.r.id}/rewrite`, { mode: 'passage', section_key: before.sections[0].key, text: 'Texto reescrito pela terapeuta.', instruction: 'Tornar mais técnico', action: 'tecnico' }));
  assert.ok(out.text);
  const after = ok(await api('GET', `/api/reports/${S.r.id}`)).content;
  assert.deepEqual(after, before);
  const comp = ok(await api('POST', `/api/reports/${S.r.id}/rewrite`, { mode: 'passage', section_key: before.sections[0].key, text: 'Texto reescrito pela terapeuta.', action: 'complementar' }));
  assert.ok(comp.text);
  const last = fs.readFileSync(process.env.MOCK_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.task === 'rewrite.passage').pop();
  assert.ok(/SOMENTE informações presentes/.test(last.text));
});

await step('Auditoria: número sem origem, divergências e integridade dos documentos', async () => {
  const r = ok(await api('POST', `/api/reports/${S.r.id}/review`));
  const iss = r.review.issues;
  assert.ok(iss.some((i) => i.category === 'afirmacao_sem_sustentacao' && /"87"/.test(i.problem)), 'escore inventado apontado');
  assert.ok(!iss.some((i) => /"62"/.test(i.problem)), 'escore real não é apontado');
  assert.ok(!iss.some((i) => /ainda não foram consolidadas|mudaram depois/.test(i.problem)));
  const gen = fs.readFileSync(process.env.MOCK_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.task === 'review').pop();
  assert.ok(/Auditoria do relatório consolidado/.test(gen.text));
});

await step('Documento removido deixa a consolidação desatualizada e a auditoria avisa', async () => {
  const escola = S.sources.find((s) => s.filename === 'escola.txt');
  ok(await api('DELETE', `/api/reports/${S.r.id}/sources/${escola.id}`, { remove_original: false }));
  const r = ok(await api('GET', `/api/reports/${S.r.id}`));
  assert.equal(r.consolidation_stale, true);
  const rev = ok(await api('POST', `/api/reports/${S.r.id}/review`));
  assert.ok(rev.review.issues.some((i) => /mudaram depois da última consolidação/.test(i.problem)));
  assert.equal((await sse(`/api/reports/${S.r.id}/generate`, {})).status, 409);
  const docs = ok(await api('GET', `/api/patients/${S.p.id}/files`));
  assert.ok(docs.some((d) => d.filename === 'escola.txt'), 'original continua no prontuário');
  ok(await api('POST', `/api/reports/${S.r.id}/consolidate`));
});

await step('Documentos já existentes do prontuário entram como fonte', async () => {
  const av = ok(await api('GET', `/api/reports/${S.r.id}/sources-available`));
  const f = av.files.find((x) => x.filename === 'escola.txt');
  assert.ok(f);
  ok(await api('POST', `/api/reports/${S.r.id}/sources/existing`, { patient_file_ids: [f.id] }), 201);
  const r = await waitSources(S.r.id);
  assert.ok(r.sources.some((s) => s.filename === 'escola.txt' && s.status === 'lido'));
});

await step('Documento de outra criança é sinalizado', async () => {
  const outro = 'AVALIAÇÃO DE TERAPIA OCUPACIONAL\nNome: Joaquim Ferreira\nData de nascimento: 01/01/2018\nData da avaliação: 01/02/2023\n\n1. CONCLUSÃO\nCriança apresentou boa participação nas atividades propostas durante a sessão.';
  const up = ok(await api('POST', `/api/reports/${S.r.id}/sources`, undefined, { form: files([['outro.txt', Buffer.from(outro), 'text/plain']]) }), 201);
  const r = await waitSources(S.r.id);
  const s = r.sources.find((x) => x.id === up[0].id);
  assert.equal(s.patient_check.ok, false);
  assert.ok(s.warnings[0].text.includes('Confira se este documento é desta criança'));
  ok(await api('DELETE', `/api/reports/${S.r.id}/sources/${s.id}`, { remove_original: true }));
  const docs = ok(await api('GET', `/api/patients/${S.p.id}/files`));
  assert.ok(!docs.some((d) => d.filename === 'outro.txt'), 'original de outra criança removido a pedido');
  ok(await api('POST', `/api/reports/${S.r.id}/consolidate`));
});

await step('Exportação em Word e PDF e retomada depois', async () => {
  const docx = await api('GET', `/api/reports/${S.r.id}/export/docx`, undefined, { raw: true });
  assert.equal(docx.status, 200);
  const zip = await JSZip.loadAsync(Buffer.from(await docx.arrayBuffer()));
  const xml = await zip.file('word/document.xml').async('string');
  assert.ok(xml.includes('Seção criada pela terapeuta.'));
  const pdf = await api('GET', `/api/reports/${S.r.id}/export/pdf`, undefined, { raw: true });
  assert.equal(pdf.status, 200);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  const again = ok(await api('GET', `/api/reports/${S.r.id}`));
  assert.equal(again.content.sections.at(-1).title, 'Observações extras');
  const list = ok(await api('GET', `/api/patients/${S.p.id}/reports`));
  assert.ok(list.find((x) => x.id === S.r.id).consolidated);
});

await step('Documentos de criança sem cadastro: cadastro automático com os dados dos documentos', async () => {
  const before = (await db("SELECT count(*)::int n FROM patients WHERE owner_id=(SELECT id FROM users WHERE email='consol@clinica.com')"))[0].n;
  const d1 = 'AVALIAÇÃO DE TERAPIA OCUPACIONAL\nNome: Joana Nogueira | Sexo: feminino\nData de nascimento: 03/04/2020\nMãe: Carla Nogueira\nPai: Bruno Nogueira\nEscola: EMEI Pequeno Príncipe – 2º ano\nDiagnóstico: TEA nível 1 (laudo neuropediátrico)\nData da avaliação: 12/08/2024\n\n1. CONCLUSÃO\nJoana apresentou hiperresponsividade tátil com impacto na alimentação e no vestuário.';
  const d2 = 'RELATÓRIO ESCOLAR\nAluna: Joana Nogueira\nData de nascimento: 03/04/2020\nData: 10/09/2024\n\n1. PARTICIPAÇÃO\nA professora relata que Joana evita atividades com tinta e cola durante a aula.';
  const r = ok(await api('POST', '/api/reports/consolidated/from-files', undefined, { form: files([
    ['joana_avaliacao.txt', Buffer.from(d1), 'text/plain'], ['joana_escola.txt', Buffer.from(d2), 'text/plain'],
    ['pedro.docx', fs.readFileSync(path.join(FIX, 'modelo_avaliacao.docx')), DOCX],
  ]) }), 201);
  assert.equal(r.patient_created, true);
  assert.equal(r.patient_name, 'Joana Nogueira');
  assert.ok(r.warnings.some((w) => /pedro\.docx/.test(w) && /outra criança/.test(w)), JSON.stringify(r.warnings));
  const p = ok(await api('GET', `/api/patients/${r.patient_id}`));
  assert.equal(p.birthDate, '2020-04-03');
  assert.equal(p.sex, 'Feminino');
  assert.equal(p.school, 'EMEI Pequeno Príncipe');
  assert.equal(p.diagnosis, 'TEA nível 1 (laudo neuropediátrico)');
  assert.deepEqual(p.guardians.map((g) => [g.name, g.relation]), [['Carla Nogueira', 'mãe'], ['Bruno Nogueira', 'pai']]);
  assert.ok(/criado automaticamente/.test(p.notes));
  assert.equal((await db("SELECT count(*)::int n FROM patients WHERE owner_id=(SELECT id FROM users WHERE email='consol@clinica.com')"))[0].n, before + 1);
  const rs = await waitSources(r.report_id);
  assert.equal(rs.sources.length, 3);
  assert.ok(rs.sources.every((s) => s.status === 'lido'), JSON.stringify(rs.sources.map((s) => s.error)));
  assert.equal(rs.sources.find((s) => s.filename === 'pedro.docx').patient_check.ok, false, 'documento de outra criança sinalizado');
  const rep = ok(await api('GET', `/api/reports/${r.report_id}`));
  assert.equal(rep.auto_patient.created, true);
  const docs = ok(await api('GET', `/api/patients/${r.patient_id}/files`));
  assert.equal(docs.length, 3, 'originais no prontuário da criança nova');
  const log = fs.readFileSync(process.env.MOCK_LOG, 'utf8');
  assert.ok(!/(?<![\p{L}])Joana(?![\p{L}])/u.test(log) && !log.includes('Carla Nogueira') && !log.includes('03/04/2020'), 'dados da criança nova não chegam à IA');
});

await step('Documentos de criança já cadastrada: usa o cadastro existente', async () => {
  const before = (await db("SELECT count(*)::int n FROM patients WHERE owner_id=(SELECT id FROM users WHERE email='consol@clinica.com')"))[0].n;
  const r = ok(await api('POST', '/api/reports/consolidated/from-files', undefined, { form: files([['outra_copia.txt', Buffer.from('REAVALIAÇÃO\nNome: Pedro Exemplo\nData de nascimento: 10/02/2019\nData da reavaliação: 01/12/2024\n\n1. CONCLUSÃO\nPedro manteve boa evolução na modulação tátil durante o semestre.'), 'text/plain']]) }), 201);
  assert.equal(r.patient_created, false);
  assert.equal(r.patient_id, S.p.id);
  assert.equal((await db("SELECT count(*)::int n FROM patients WHERE owner_id=(SELECT id FROM users WHERE email='consol@clinica.com')"))[0].n, before);
  await waitSources(r.report_id);
});

await step('Sem nome da criança nos documentos: nada é cadastrado e a terapeuta é orientada', async () => {
  const before = (await db('SELECT count(*)::int n FROM reports'))[0].n;
  const r = await api('POST', '/api/reports/consolidated/from-files', undefined, { form: files([['sem_nome.txt', Buffer.from('Observações da sessão: participou bem das atividades de balanço e circuito.'), 'text/plain']]) });
  assert.equal(r.status, 400);
  assert.ok(/nome da criança/.test(r.body.error));
  assert.equal((await db('SELECT count(*)::int n FROM reports'))[0].n, before);
});

await step('Relatório final aprovado é reaberto ao chegarem novos documentos (versão aprovada preservada)', async () => {
  ok(await api('POST', `/api/reports/${S.r.id}/approve`, { acknowledge: true }));
  const r = ok(await api('POST', '/api/reports/consolidated/from-files', undefined, { form: files([['nova_sessao.txt', Buffer.from('EVOLUÇÃO\nNome: Pedro Exemplo\nData de nascimento: 10/02/2019\nData da avaliação: 10/12/2024\n\n1. EVOLUÇÃO\nPedro aceitou participar de atividades com espuma e areia molhada durante toda a sessão.'), 'text/plain']]) }), 201);
  assert.equal(r.report_id, S.r.id);
  assert.equal(r.reopened, true);
  const rep = ok(await api('GET', `/api/reports/${S.r.id}`));
  assert.equal(rep.status, 'rascunho');
  assert.ok(rep.reopened);
  const vers = ok(await api('GET', `/api/reports/${S.r.id}/versions`));
  assert.ok(vers.some((v) => v.reason === 'Versão aprovada'));
  const list = ok(await api('GET', `/api/patients/${S.p.id}/reports`));
  assert.equal(list.filter((x) => x.consolidated).length, 1, 'continua um único relatório final');
  await waitSources(S.r.id);
});

await step('Layout idêntico ao modelo Word: cores e itálico por seção, tabela de identificação, cabeçalho e fechamento', async () => {
  const fd = new FormData();
  fd.append('kind', 'avaliacao_inicial');
  fd.append('file', new Blob([fs.readFileSync(path.join(FIX, 'modelo_rico.docx'))], { type: DOCX }), 'modelo_rico.docx');
  const t = ok(await api('POST', '/api/templates', undefined, { form: fd }), 201);
  for (let i = 0; i < 60; i++) { const x = ok(await api('GET', `/api/templates/${t.id}`)); if (x.status === 'pronto') break; await new Promise((r) => setTimeout(r, 200)); }
  ok(await api('PUT', '/api/system/settings', { profile: { name: 'Rita Moraes', council: 'CREFITO-3', councilNumber: '999-TO', city: 'Campinas' } }));
  const rep = ok(await api('POST', '/api/reports', { patient_id: S.p.id, kind: 'avaliacao_inicial', template_id: t.id }), 201);
  const g = await sse(`/api/reports/${rep.id}/generate`, {});
  assert.ok(g.events.some((e) => e.ev === 'done'));
  const res = await api('GET', `/api/reports/${rep.id}/export/docx`, undefined, { raw: true });
  const zip = await JSZip.loadAsync(Buffer.from(await res.arrayBuffer()));
  const xml = await zip.file('word/document.xml').async('string');
  const styles = await zip.file('word/styles.xml').async('string');
  assert.ok(/Georgia/.test(styles), 'fonte do modelo');
  for (const c of ['1F4E79', 'C0504D', '37863C', '7F3F98']) assert.ok(xml.includes(`w:val="${c}"`), `cor do título ${c}`);
  assert.ok(/<w:i\/>/.test(xml), 'itálico da seção 3 preservado');
  assert.ok(/<w:tbl>/.test(xml) && xml.includes('Pedro Exemplo') && xml.includes('10/02/2019'), 'tabela de identificação preenchida com o cadastro');
  assert.ok(!xml.includes('Maria Exemplo') && !xml.includes('01/01/2018') && !xml.includes('José Exemplo'), 'nenhum dado de exemplo do modelo');
  assert.ok(xml.includes('Clínica Girassol'), 'cabeçalho do corpo mantido');
  assert.ok(xml.includes('Terapeuta Ocupacional – CREFITO-3 999-TO'), 'fechamento no mesmo número de linhas do modelo');
  const hdr = Object.keys(zip.files).filter((n) => /word\/header/.test(n));
  assert.ok(hdr.length && (await zip.file(hdr[0]).async('string')).includes('Clínica Girassol'), 'cabeçalho da página do modelo');
  const pdf = await api('GET', `/api/reports/${rep.id}/export/pdf`, undefined, { raw: true });
  assert.equal(pdf.status, 200);
  S.richTpl = t.id;
  ok(await api('DELETE', `/api/reports/${rep.id}`, {}));
});

await step('Fontes do modelo: detecta a que falta no servidor e instala a fonte enviada', async () => {
  const f = ok(await api('GET', `/api/templates/${S.richTpl}/fonts`));
  const georgia = f.fonts.find((x) => x.name === 'Georgia');
  assert.ok(georgia, JSON.stringify(f));
  assert.ok(['ausente', 'instalada'].includes(georgia.status));
  const bad = await api('POST', '/api/fonts', undefined, { form: files([['falsa.ttf', Buffer.from('não é fonte'), 'font/ttf']]) });
  assert.equal(bad.status, 400);
  const ttf = execFileSync('fc-list', ['--format', '%{file}\n']).toString().split('\n').find((x) => /\.ttf$/i.test(x) && !/\[/.test(x));
  const up = ok(await api('POST', '/api/fonts', undefined, { form: files([[path.basename(ttf), fs.readFileSync(ttf), 'font/ttf']]) }), 201);
  assert.ok(up.added[0].family);
  const list = ok(await api('GET', '/api/fonts'));
  assert.equal(list.length, 1);
  ok(await api('DELETE', `/api/fonts/${list[0].file_id}`));
  assert.equal(ok(await api('GET', '/api/fonts')).length, 0);
});

await step('Um documento completa o que o outro deixou em branco e tira a dúvida do outro', async () => {
  const bia = ok(await api('POST', '/api/patients', { name: 'Bia Souza' }), 201);
  const rep = ok(await api('POST', '/api/reports/consolidated', { patient_id: bia.id }), 201);
  const a = 'AVALIAÇÃO DE TERAPIA OCUPACIONAL\nNome: Bia Souza\nData de nascimento: ____\nEscola:\nSexo: a confirmar\nDiagnóstico: suspeita de TEA, aguardando avaliação neuropediátrica\nData da avaliação: 10/01/2024\n\n1. CONCLUSÃO\nBia apresentou busca intensa por movimento e baixa tolerância a ruídos durante a sessão.';
  const b = 'RELATÓRIO DE ACOMPANHAMENTO\nNome: Bia Souza\nData de nascimento: 15/07/2019\nSexo: feminino\nEscola: Colégio Aurora\nDiagnóstico: TEA nível 1 (laudo neuropediátrico)\nMãe: Paula Souza – Telefone: (19) 98888-7777\nData da avaliação: 20/06/2024\n\n1. CONCLUSÃO\nO laudo neuropediátrico confirma TEA nível 1, com indicação de terapia ocupacional semanal.';
  const c = 'RELATÓRIO DA ESCOLA\nAluna: Bia Souza\nData de nascimento: 15/07/2019\nEscola: Colégio Horizonte\nData: 02/09/2024\n\n1. PARTICIPAÇÃO\nA professora relata que Bia tampa os ouvidos no recreio e prefere brincar sozinha no canto da sala.';
  ok(await api('POST', `/api/reports/${rep.id}/sources`, undefined, { form: files([['bia_a.txt', Buffer.from(a), 'text/plain'], ['bia_b.txt', Buffer.from(b), 'text/plain'], ['bia_c.txt', Buffer.from(c), 'text/plain']]) }), 201);
  const r = await waitSources(rep.id);
  const p = ok(await api('GET', `/api/patients/${bia.id}`));
  assert.equal(p.birthDate, '2019-07-15', 'nascimento em branco num documento, informado em outro');
  assert.equal(p.sex, 'Feminino', '"a confirmar" num documento, informado em outro');
  assert.equal(p.diagnosis, 'TEA nível 1 (laudo neuropediátrico)', 'registro definitivo esclarece a suspeita');
  assert.deepEqual(p.guardians.map((g) => [g.name, g.relation, g.phone]), [['Paula Souza', 'mãe', '(19) 98888-7777']]);
  assert.ok(['', 'Colégio Aurora', 'Colégio Horizonte'].includes(p.school));
  const fill = r.patient_fill;
  assert.ok(fill.filled.some((f) => f.field === 'diagnosis' && /suspeita/.test(f.clarifies)));
  const sc = fill.conflicts.find((x) => x.field === 'school');
  assert.deepEqual(sc.options.map((o) => o.value).sort(), ['Colégio Aurora', 'Colégio Horizonte']);
  const det = ok(await api('GET', `/api/reports/${rep.id}/sources/${r.sources.find((x) => x.filename === 'bia_a.txt').id}`));
  assert.ok(det.extraction.blank_fields.includes('Data de nascimento') && det.extraction.blank_fields.includes('Escola'));
  assert.ok(det.extraction.doubts.some((d) => d.verified));
  const cons = ok(await api('POST', `/api/reports/${rep.id}/consolidate`)).consolidation;
  assert.ok(cons.result.filled_gaps.length >= 1, 'lacuna preenchida por outro documento');
  assert.ok(cons.result.clarifications.length >= 1, 'dúvida esclarecida por outro documento');
  const g = await sse(`/api/reports/${rep.id}/generate`, {});
  assert.ok(g.events.some((e) => e.ev === 'done'));
  const gen = fs.readFileSync(process.env.MOCK_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.task === 'report.generate').pop();
  assert.ok(gen.text.includes('Lacunas de um documento preenchidas por outro') && gen.text.includes('Dúvidas de um documento esclarecidas por outro'));
  assert.ok(gen.text.includes('Campos/tópicos EM BRANCO neste documento'));
  const rev = ok(await api('POST', `/api/reports/${rep.id}/review`));
  assert.ok(rev.review.issues.some((i) => /Escola: os documentos trazem valores diferentes/.test(i.problem)));
  const after = ok(await api('POST', `/api/reports/${rep.id}/patient-fill`, { field: 'school', value: 'Colégio Horizonte' }));
  assert.equal(after.patient_fill.conflicts.length, 0);
  assert.equal(ok(await api('GET', `/api/patients/${bia.id}`)).school, 'Colégio Horizonte');
  const docx = await api('GET', `/api/reports/${rep.id}/export/docx`, undefined, { raw: true });
  const xml = await (await JSZip.loadAsync(Buffer.from(await docx.arrayBuffer()))).file('word/document.xml').async('string');
  assert.ok(xml.includes('15/07/2019') && xml.includes('Paula Souza'), 'identificação do relatório com os dados completados');
});

await step('Isolamento: outra conta não vê documentos nem consolida', async () => {
  const mine = cookie;
  await db('INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3)', ['outra-consol@clinica.com', 'Outra', await bcrypt.hash('Outra-senha-forte-1', 10)]);
  cookie = '';
  ok(await api('POST', '/api/auth/login', { email: 'outra-consol@clinica.com', password: 'Outra-senha-forte-1' }));
  assert.equal((await api('GET', `/api/reports/${S.r.id}/sources`)).status, 404);
  assert.equal((await api('POST', `/api/reports/${S.r.id}/consolidate`)).status, 404);
  assert.equal((await api('GET', `/api/reports/${S.r.id}/sources/${S.sources[0].id}`)).status, 404);
  cookie = mine;
});

console.log(`\n${passed} verificações do relatório consolidado aprovadas.`);
