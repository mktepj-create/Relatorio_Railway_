// Teste ponta a ponta da importação de avaliações já realizadas (servidor com AI_PROVIDER=mock).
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
async function api(method, url, body, { form } = {}) {
  const h = { 'X-Requested-With': 'to-app', ...(cookie ? { cookie } : {}) };
  let payload;
  if (form) payload = form; else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const txt = await res.text();
  let json; try { json = JSON.parse(txt); } catch { json = txt; }
  return { status: res.status, body: json };
}
const ok = (r, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body).slice(0, 500)); return r.body; };
const db = async (sql, params) => { const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect(); try { return (await c.query(sql, params)).rows; } finally { await c.end(); } };
const files = (list, fields = {}) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  for (const [name, buf, type] of list) fd.append('files', new Blob([buf], { type }), name);
  return fd;
};
async function waitImport(id) {
  for (let i = 0; i < 120; i++) {
    const r = ok(await api('GET', `/api/imports/${id}`));
    if (r.status !== 'processando') return r;
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('importação não processou');
}
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'imp-'));
const S = {};

console.log('E2E — importação de avaliações');

await step('Conta, crianças e modelo cadastrados', async () => {
  await db('INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3)', ['import@clinica.com', 'Helena Costa', await bcrypt.hash('senhaImport123', 10)]);
  ok(await api('POST', '/api/auth/login', { email: 'import@clinica.com', password: 'senhaImport123' }));
  S.pedro = ok(await api('POST', '/api/patients', { name: 'Pedro Exemplo', birthDate: '2019-02-10', guardians: [{ name: 'Ana Exemplo', relation: 'mãe' }] }), 201);
  S.outro = ok(await api('POST', '/api/patients', { name: 'Marina Duarte', birthDate: '2018-07-01' }), 201);
  const fd = new FormData();
  fd.append('kind', 'avaliacao_inicial');
  fd.append('file', new Blob([fs.readFileSync(path.join(FIX, 'modelo_avaliacao.docx'))], { type: DOCX }), 'modelo.docx');
  S.tpl = ok(await api('POST', '/api/templates', undefined, { form: fd }), 201);
  for (let i = 0; i < 60; i++) { const t = ok(await api('GET', `/api/templates/${S.tpl.id}`)); if (t.status !== 'processando') { S.tplFull = t; break; } await new Promise((r) => setTimeout(r, 200)); }
  assert.equal(S.tplFull.status, 'pronto');
});

await step('Word: identifica criança, data, tipo e modelo; texto preservado sem alteração', async () => {
  const up = ok(await api('POST', '/api/imports', undefined, { form: files([['avaliacao_pedro.docx', fs.readFileSync(path.join(FIX, 'modelo_avaliacao.docx')), DOCX]]) }), 201);
  S.imp1 = await waitImport(up[0].id);
  const p = S.imp1.proposal;
  assert.equal(S.imp1.status, 'revisao', S.imp1.error);
  assert.equal(p.patient.mode, 'existing');
  assert.equal(p.patient.id, S.pedro.id);
  assert.equal(p.patient.confidence, 'alta');
  assert.equal(p.assessment_date, '2024-03-05');
  assert.equal(p.kind, 'avaliacao_inicial');
  assert.equal(p.template_id, S.tpl.id);
  const motivo = p.sections.find((s) => /MOTIVO/.test(s.title));
  assert.ok(motivo, 'seção de motivo reconhecida');
  assert.ok(motivo.content.startsWith('Pedro foi encaminhado pela neuropediatra'), 'texto original com o nome real, sem marcadores');
  assert.ok(!p.sections.some((s) => /\[CRIANÇA\]/.test(s.content)), 'nenhum marcador no conteúdo');
  // Cada seção é cópia exata de linhas do original.
  const original = S.imp1.lines.join('\n');
  for (const s of p.sections) assert.ok(original.includes(s.content), `seção "${s.title}" não confere com o original`);
  const enc = p.fields.find((f) => f.field_key === 'contexto.encaminhamento');
  assert.ok(enc.verified && enc.include);
  const fake = p.fields.find((f) => f.field_key === 'contexto.queixa');
  assert.ok(fake && !fake.verified && !fake.include, 'trecho inexistente no original fica desmarcado');
  assert.ok(p.warnings.some((w) => /não conferem com o texto original/.test(w.text)));
  assert.deepEqual(S.imp1.duplicates, []);
});

await step('Privacidade: nome da criança, responsável e nascimento não chegam à IA', async () => {
  const lines = fs.readFileSync(process.env.MOCK_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((l) => l.task === 'import.analyze');
  assert.ok(lines.length >= 1);
  for (const l of lines) {
    for (const s of ['Pedro', 'Exemplo', 'Ana Exemplo', '10/02/2019']) assert.ok(!new RegExp(`(?<![\\p{L}])${s}(?![\\p{L}])`, 'u').test(l.text), `enviado à IA: ${s}`);
    assert.ok(l.text.includes('[CRIANÇA]') && l.text.includes('[DATA DE NASCIMENTO]'));
  }
});

await step('Prévia do documento original em páginas', async () => {
  const r = ok(await api('GET', `/api/imports/${S.imp1.id}/preview`));
  assert.ok(r.pages.length >= 1 && r.pages[0].startsWith('data:image/'));
});

await step('Confirmação exige data e cria relatório aprovado com o original anexado', async () => {
  const p = S.imp1.proposal;
  const body = {
    patient: { mode: 'existing', id: p.patient.id }, kind: p.kind, template_id: p.template_id, title: p.title,
    sections: p.sections, fields: p.fields.filter((f) => f.include).map((f) => ({ field_key: f.field_key, value: f.value })), approve: true,
  };
  assert.equal((await api('POST', `/api/imports/${S.imp1.id}/confirm`, { ...body })).status, 400, 'sem data');
  const r = ok(await api('POST', `/api/imports/${S.imp1.id}/confirm`, { ...body, assessment_date: p.assessment_date }));
  S.report1 = r.report_id;
  const rep = ok(await api('GET', `/api/reports/${r.report_id}`));
  assert.equal(rep.status, 'aprovado');
  assert.equal(rep.assessment_date, '2024-03-05');
  assert.equal(rep.patient_id, S.pedro.id);
  assert.ok(rep.imported?.file_id);
  assert.ok(rep.values['contexto.encaminhamento'].startsWith('Pedro foi encaminhado'));
  assert.equal(rep.values['contexto.queixa'], undefined);
  assert.equal(rep.content.sections.find((s) => /MOTIVO/.test(s.title)).content, p.sections.find((s) => /MOTIVO/.test(s.title)).content);
  const docs = ok(await api('GET', `/api/patients/${S.pedro.id}/files`));
  assert.ok(docs.some((d) => d.file_id === rep.imported.file_id), 'original nos documentos do prontuário');
  const tl = ok(await api('GET', `/api/patients/${S.pedro.id}/timeline`));
  assert.ok(tl.some((i) => i.type === 'report' && i.id === r.report_id));
  assert.ok(r.final_report_id, 'avaliação importada vai para o relatório final da criança');
  const srcs = ok(await api('GET', `/api/reports/${r.final_report_id}/sources`));
  assert.ok(srcs.sources.some((x) => x.origin_report_id === r.report_id));
  const again = await api('POST', `/api/imports/${S.imp1.id}/confirm`, { ...body, assessment_date: p.assessment_date });
  assert.equal(again.status, 409, 'não confirma duas vezes');
});

await step('Relatório importado serve de referência para a reavaliação', async () => {
  const r = ok(await api('POST', '/api/reports', { patient_id: S.pedro.id, kind: 'reavaliacao' }), 201);
  assert.equal(r.reference_report_id, S.report1);
  assert.equal(r.values['periodo.inicio'], '2024-03-05');
  ok(await api('DELETE', `/api/reports/${r.id}`));
});

await step('Duplicidade: mesmo arquivo é bloqueado até confirmação explícita; descartar apaga o arquivo', async () => {
  const up = ok(await api('POST', '/api/imports', undefined, { form: files([['de_novo.docx', fs.readFileSync(path.join(FIX, 'modelo_avaliacao.docx')), DOCX]]) }), 201);
  const imp = await waitImport(up[0].id);
  assert.ok(imp.duplicates.some((d) => d.type === 'arquivo_identico' && d.report_id === S.report1));
  const p = imp.proposal;
  const r = await api('POST', `/api/imports/${imp.id}/confirm`, { patient: { mode: 'existing', id: S.pedro.id }, kind: p.kind, assessment_date: p.assessment_date, sections: p.sections, approve: true });
  assert.equal(r.status, 409);
  assert.ok(r.body.duplicates.length >= 1);
  ok(await api('POST', `/api/imports/${imp.id}/discard`));
  assert.equal((await db('SELECT count(*)::int n FROM files WHERE id=$1', [imp.file_id]))[0].n, 0);
  const list = ok(await api('GET', '/api/imports'));
  assert.ok(!list.some((i) => i.id === imp.id), 'descartada some da lista');
});

await step('Duplicidade: mesmo conteúdo em outro formato (PDF) é detectado', async () => {
  const up = ok(await api('POST', '/api/imports', undefined, { form: files([['avaliacao.pdf', fs.readFileSync(path.join(FIX, 'modelo_avaliacao.pdf')), 'application/pdf']]) }), 201);
  const imp = await waitImport(up[0].id);
  assert.equal(imp.proposal.patient.id, S.pedro.id);
  assert.ok(imp.duplicates.some((d) => ['conteudo_semelhante', 'texto_identico'].includes(d.type)), JSON.stringify(imp.duplicates));
  ok(await api('POST', `/api/imports/${imp.id}/discard`));
});

await step('Imagem (foto/escaneado): OCR local identifica a criança', async () => {
  execFileSync('pdftoppm', ['-png', '-r', '150', '-l', '1', path.join(FIX, 'modelo_avaliacao.pdf'), path.join(tmp, 'pg')]);
  const png = fs.readFileSync(path.join(tmp, fs.readdirSync(tmp).find((f) => f.endsWith('.png'))));
  const up = ok(await api('POST', '/api/imports', undefined, { form: files([['foto.png', png, 'image/png']]) }), 201);
  const imp = await waitImport(up[0].id);
  assert.equal(imp.status, 'revisao', imp.error);
  assert.equal(imp.method, 'ocr');
  assert.ok(imp.ocrConfidence > 60);
  assert.equal(imp.proposal.patient.id, S.pedro.id);
  assert.equal(imp.proposal.assessment_date, '2024-03-05');
  assert.ok(imp.proposal.warnings.some((w) => /OCR/.test(w.text)));
  ok(await api('POST', `/api/imports/${imp.id}/discard`));
});

await step('Criança nova: dados do documento viram cadastro só após revisão', async () => {
  const txt = 'RELATÓRIO DE REAVALIAÇÃO EM TERAPIA OCUPACIONAL\n\n1. IDENTIFICAÇÃO\nNome: Joana Nogueira\nData de nascimento: 03/04/2020\nMãe: Carla Nogueira\nData da reavaliação: 12/08/2024\n\n2. CONCLUSÃO\nJoana apresentou avanço na tolerância a texturas e maior participação nas brincadeiras de parquinho.';
  const up = ok(await api('POST', '/api/imports', undefined, { form: files([['joana.txt', Buffer.from(txt), 'text/plain']]) }), 201);
  const imp = await waitImport(up[0].id);
  const p = imp.proposal;
  assert.equal(p.patient.mode, 'new');
  assert.equal(p.patient.name, 'Joana Nogueira');
  assert.equal(p.patient.birthDate, '2020-04-03');
  assert.equal(p.patient.guardians[0].name, 'Carla Nogueira');
  assert.equal(p.kind, 'reavaliacao');
  assert.equal(p.assessment_date, '2024-08-12');
  assert.equal((await db("SELECT count(*)::int n FROM patients WHERE owner_id=(SELECT id FROM users WHERE email='import@clinica.com')"))[0].n, 2, 'nada criado antes da confirmação');
  const log = fs.readFileSync(process.env.MOCK_LOG, 'utf8');
  assert.ok(!log.includes('Joana') && !log.includes('Nogueira') && !log.includes('03/04/2020'), 'nome novo não chega à IA');
  const r = ok(await api('POST', `/api/imports/${imp.id}/confirm`, {
    patient: { mode: 'new', data: { name: p.patient.name, birthDate: p.patient.birthDate, guardians: p.patient.guardians } },
    kind: p.kind, assessment_date: p.assessment_date, sections: p.sections, approve: false,
  }));
  assert.ok(r.new_patient);
  const pat = ok(await api('GET', `/api/patients/${r.patient_id}`));
  assert.equal(pat.name, 'Joana Nogueira');
  const rep = ok(await api('GET', `/api/reports/${r.report_id}`));
  assert.equal(rep.status, 'rascunho');
});

await step('Lote: arquivo repetido no mesmo envio não duplica; formato inválido é recusado', async () => {
  const buf = Buffer.from('RELATÓRIO\nNome: Marina Duarte\nData da avaliação: 01/09/2024\n1. CONCLUSÃO\nMarina participou de todas as propostas da sessão com engajamento.');
  const up = ok(await api('POST', '/api/imports', undefined, { form: files([['a.txt', buf, 'text/plain'], ['b.txt', buf, 'text/plain'], ['planilha.xlsx', Buffer.from('x'), 'application/octet-stream']]) }), 201);
  assert.equal(up.length, 3);
  assert.ok(up[1].reused && up[1].id === up[0].id);
  assert.ok(up[2].error && /não suportado/i.test(up[2].error));
  const imp = await waitImport(up[0].id);
  assert.equal(imp.proposal.patient.id, S.outro.id);
  S.marinaImport = imp.id;
});

await step('IA desativada: importação continua com regras locais', async () => {
  ok(await api('PUT', '/api/system/settings', { ai: { enabled: false } }));
  const buf = Buffer.from('AVALIAÇÃO DE TERAPIA OCUPACIONAL\nNome: Marina Duarte\nData da avaliação: 15/10/2024\n\nHISTÓRICO\nSem intercorrências na gestação.\n\nCONCLUSÃO\nIndicado acompanhamento semanal.');
  const before = fs.readFileSync(process.env.MOCK_LOG, 'utf8').length;
  const up = ok(await api('POST', '/api/imports', undefined, { form: files([['local.txt', buf, 'text/plain']]) }), 201);
  const imp = await waitImport(up[0].id);
  assert.equal(imp.ai_used, false);
  assert.equal(fs.readFileSync(process.env.MOCK_LOG, 'utf8').length, before, 'nenhuma chamada à IA');
  assert.deepEqual(imp.proposal.sections.map((s) => s.title), ['HISTÓRICO', 'CONCLUSÃO']);
  assert.equal(imp.proposal.sections[1].content, 'Indicado acompanhamento semanal.');
  assert.equal(imp.proposal.assessment_date, '2024-10-15');
  assert.ok(imp.proposal.warnings.some((w) => /desativada/.test(w.text)));
  ok(await api('PUT', '/api/system/settings', { ai: { enabled: true } }));
});

await step('Isolamento: outra conta não vê nem confirma importações', async () => {
  const mine = cookie;
  await db('INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3)', ['outra-import@clinica.com', 'Outra', await bcrypt.hash('senhaOutra1234', 10)]);
  cookie = '';
  ok(await api('POST', '/api/auth/login', { email: 'outra-import@clinica.com', password: 'senhaOutra1234' }));
  assert.equal((await api('GET', `/api/imports/${S.marinaImport}`)).status, 404);
  assert.equal((await api('GET', `/api/imports/${S.marinaImport}/preview`)).status, 404);
  assert.equal((await api('POST', `/api/imports/${S.marinaImport}/confirm`, {})).status, 404);
  assert.equal(ok(await api('GET', '/api/imports')).length, 0);
  cookie = mine;
});

await step('Arquivo .doc (Word antigo) é convertido e importado', async () => {
  const zip = await JSZip.loadAsync(fs.readFileSync(path.join(FIX, 'modelo_avaliacao.docx')));
  assert.ok(zip);
  fs.copyFileSync(path.join(FIX, 'modelo_avaliacao.docx'), path.join(tmp, 'x.docx'));
  execFileSync('soffice', ['--headless', '--convert-to', 'doc', '--outdir', tmp, path.join(tmp, 'x.docx')], { stdio: 'ignore' });
  const up = ok(await api('POST', '/api/imports', undefined, { form: files([['antigo.doc', fs.readFileSync(path.join(tmp, 'x.doc')), 'application/msword']]) }), 201);
  const imp = await waitImport(up[0].id);
  assert.equal(imp.status, 'revisao', imp.error);
  assert.equal(imp.proposal.patient.id, S.pedro.id);
  ok(await api('POST', `/api/imports/${imp.id}/discard`));
});

await step('Senha fraca: aviso no login, troca por outra fraca recusada, aviso some com senha forte', async () => {
  await db('INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3)', ['fraca@clinica.com', 'Senha Fraca', await bcrypt.hash('1234567890', 10)]);
  cookie = '';
  const r = ok(await api('POST', '/api/auth/login', { email: 'fraca@clinica.com', password: '1234567890' }));
  assert.equal(r.user.passwordWeak, true);
  assert.equal(ok(await api('GET', '/api/auth/status')).user.passwordWeak, true);
  for (const bad of ['0987654321', 'aaaaaaaaaaaa', 'qwertyuiop', 'fraca12345678']) assert.equal((await api('POST', '/api/auth/password', { current: '1234567890', next: bad })).status, 400, bad);
  ok(await api('POST', '/api/auth/password', { current: '1234567890', next: 'Girassol-azul-na-janela' }));
  assert.equal(ok(await api('GET', '/api/auth/status')).user.passwordWeak, false);
});

console.log(`\n${passed} verificações da importação aprovadas.`);
