// Fluxo completo com documentos oficiais fixos (servidor com AI_PROVIDER=mock):
// cadastro → seleção → links para mãe e escola → preenchimento no celular → recebimento → documento original
// preenchido automaticamente → integração ao prontuário → uso no relatório final → revisão e exportação.
// O pacote oficial é sintético (gerado aqui) — nenhum documento real é usado.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { inspectDocxForm, readDocxForm } from '../server/services/forms/docxForm.js';

const BASE = process.env.BASE || 'http://localhost:3101';
let cookie = '';
let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.stack?.split('\n').slice(0, 6).join('\n    ')}`); process.exitCode = 1; throw e; }
};
async function api(method, url, body, { form, anon = false, raw = false } = {}) {
  const h = { 'X-Requested-With': 'to-app', ...(cookie && !anon ? { cookie } : {}), ...(anon ? { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile' } : {}) };
  let payload;
  if (form) payload = form; else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie');
  if (sc && !anon) cookie = sc.split(';')[0];
  if (raw) return { status: res.status, buffer: Buffer.from(await res.arrayBuffer()), headers: res.headers, text: async () => '' };
  const txt = await res.text();
  let json; try { json = JSON.parse(txt); } catch { json = txt; }
  return { status: res.status, body: json };
}
const ok = (r, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body).slice(0, 600)); return r.body; };
const db = async (sql, params) => { const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect(); try { return (await c.query(sql, params)).rows; } finally { await c.end(); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const pub = (token, method, sub = '', body) => api(method, `/api/public/f/${token}${sub}`, body, { anon: true });
const tokenOf = (link) => link.split('/formulario/')[1];
const S = {};

// ---------------------------------------------------------------- pacote oficial sintético
async function familyPdf() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const form = doc.getForm();
  const T = (t, y) => page.drawText(t, { x: 40, y, size: 10, font });
  const text = (n, x, y, w) => form.createTextField(n).addToPage(page, { x, y: y - 4, width: w, height: 15, font });
  T('ROTINA SENSORIAL — QUESTIONÁRIO DO CUIDADOR', 800);
  T('Nome da criança:', 770); text('crianca_nome', 160, 770, 300);
  T('Data de nascimento:', 745); text('nasc_dia', 160, 745, 22); text('nasc_mes', 190, 745, 22); text('nasc_ano', 220, 745, 22);
  T('Sexo:', 720); for (const [n, x] of [['sexo_m', 160], ['sexo_f', 260]]) form.createCheckBox(n).addToPage(page, { x, y: 716, width: 12, height: 12 });
  page.drawText('Masculino', { x: 176, y: 718, size: 9, font }); page.drawText('Feminino', { x: 276, y: 718, size: 9, font });
  T('Nome do examinador:', 695); text('examinador', 160, 695, 250);
  T('Marque com que frequência a criança apresenta cada comportamento.', 665);
  const items = ['1. Tapa os ouvidos com barulhos altos, como liquidificador.', '2. Procura balançar o corpo quando está sentada.', '3. Recusa alimentos com texturas misturadas.'];
  items.forEach((t, i) => { T(t, 640 - i * 25); const g = form.createRadioGroup(`item_${i + 1}`); for (let v = 1; v <= 4; v++) g.addOptionToPage(String(v), page, { x: 420 + (v - 1) * 35, y: 636 - i * 25, width: 12, height: 12 }); });
  T('Comentários:', 555); text('com_1', 110, 555, 180); text('com_2', 40, 535, 500);
  T('Pontuação bruta:', 505); text('pontuacao', 140, 505, 50);
  return Buffer.from(await doc.save());
}
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
let sdtId = 500;
const run = (t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const cb = (alias) => `<w:sdt><w:sdtPr><w:alias w:val="${alias}"/><w:id w:val="${sdtId++}"/><w14:checkbox><w14:checked w14:val="0"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/><w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:t>☐</w:t></w:r></w:sdtContent></w:sdt>`;
const tx = (alias) => `<w:sdt><w:sdtPr><w:alias w:val="${alias}"/><w:id w:val="${sdtId++}"/><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent><w:r><w:t>Clique aqui para digitar texto.</w:t></w:r></w:sdtContent></w:sdt>`;
const cell = (inner) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p>${inner}</w:p></w:tc>`;
async function schoolDocx() {
  const row = (t) => `<w:tr>${cell(run(t))}${cell(cb(`${t} SIM`))}${cell(cb(`${t} NÃO`))}</w:tr>`;
  const body = `<w:p>${run('ROTINA ESCOLAR – QUESTIONÁRIO DO PROFESSOR')}</w:p><w:p>${run('Estudante: ')}${tx('Estudante')}</w:p><w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell(run('ITEM'))}${cell(run('SIM'))}${cell(run('NÃO'))}</w:tr>${row('Permanece sentado durante a roda')}${row('Usa o banheiro sem ajuda')}</w:tbl><w:p>${run('Observações do professor: ')}${tx('Observacoes')}</w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}
const none = { kind: 'none', field: '', fields: [] };
const blk = (type, text, extra = {}) => ({ type, text, number: '', answer_type: 'nenhum', audience: 'responsavel', binding: none, options: [], prefill: '', ...extra });
const SCALE = [['1', 'Nunca'], ['2', 'Às vezes'], ['3', 'Frequentemente'], ['4', 'Sempre']].map(([value, label]) => ({ value, label }));

async function makePack({ tamper = false, change = false } = {}) {
  // Os arquivos do pacote são sempre os mesmos (como num pacote real); só a estrutura muda quando pedido.
  const pdf = (S.pdfBuf ||= await familyPdf());
  const docx = (S.docxBuf ||= await schoolDocx());
  const ctl = (await inspectDocxForm(docx)).controls;
  const key = (alias) => ctl.find((c) => c.alias === alias).key;
  const famBlocks = [
    blk('secao', 'ROTINA SENSORIAL — QUESTIONÁRIO DO CUIDADOR'),
    blk('pergunta', 'Nome da criança:', { answer_type: 'texto_curto', audience: 'identificacao', prefill: 'nome_crianca', binding: { kind: 'text', field: 'crianca_nome', fields: [] } }),
    blk('pergunta', 'Data de nascimento:', { answer_type: 'data', audience: 'identificacao', prefill: 'data_nascimento', binding: { kind: 'date_parts', field: '', fields: [{ name: 'nasc_dia', role: 'dia' }, { name: 'nasc_mes', role: 'mes' }, { name: 'nasc_ano', role: 'aa' }] } }),
    blk('pergunta', 'Sexo:', { answer_type: 'escolha_unica', audience: 'identificacao', prefill: 'sexo', binding: { kind: 'checkboxes', field: '', fields: [] }, options: [{ value: 'sexo_m', label: 'Masculino' }, { value: 'sexo_f', label: 'Feminino' }] }),
    blk('pergunta', 'Nome do examinador:', { answer_type: 'texto_curto', audience: 'terapeuta', prefill: 'nome_terapeuta', binding: { kind: 'text', field: 'examinador', fields: [] } }),
    blk('instrucao', 'Marque com que frequência a criança apresenta cada comportamento.'),
    ...[['1', 'Tapa os ouvidos com barulhos altos, como liquidificador.'], ['2', 'Procura balançar o corpo quando está sentada.'], ['3', 'Recusa alimentos com texturas misturadas.']]
      .map(([n, t]) => blk('pergunta', t, { number: n, answer_type: 'escala', required: true, options: SCALE, binding: { kind: 'radio', field: `item_${n}`, fields: [] } })),
    blk('pergunta', change ? 'Comentários:' : 'Comentários:', { answer_type: 'texto_longo', binding: { kind: 'text_lines', field: '', fields: [{ name: 'com_1', chars: 30 }, { name: 'com_2', chars: 100 }] } }),
    blk('texto_terapeuta', 'Pontuação bruta:', { audience: 'terapeuta', answer_type: 'numero', binding: { kind: 'text', field: 'pontuacao', fields: [] } }),
  ];
  if (change) famBlocks[5] = blk('instrucao', 'Marque com que frequência a criança apresenta cada comportamento.', { required: false, hint: 'nova' });
  const schBlocks = [
    blk('secao', 'ROTINA ESCOLAR – QUESTIONÁRIO DO PROFESSOR'),
    blk('pergunta', 'Estudante:', { answer_type: 'texto_curto', audience: 'identificacao', prefill: 'nome_crianca', binding: { kind: 'text', field: key('Estudante'), fields: [] } }),
    ...['Permanece sentado durante a roda', 'Usa o banheiro sem ajuda'].map((t) => blk('pergunta', t, { answer_type: 'escolha_unica', required: true, binding: { kind: 'checkboxes', field: '', fields: [] }, options: [{ value: key(`${t} SIM`), label: 'SIM' }, { value: key(`${t} NÃO`), label: 'NÃO' }] })),
    blk('pergunta', 'Observações do professor:', { answer_type: 'texto_longo', binding: { kind: 'text', field: key('Observacoes'), fields: [] } }),
  ];
  const zip = new JSZip();
  zip.file('familia.pdf', pdf);
  zip.file('escola.docx', docx);
  zip.file('manifest.json', JSON.stringify({ format: 'to-documentos-oficiais', version: '1', documents: [
    { key: 'rotina_familia', order: 1, name: 'Rotina Sensorial (cuidador)', description: 'teste', recipient: 'familia', file: 'familia.pdf', source_type: 'pdf', sha256: tamper ? sha(Buffer.from('x')) : sha(pdf), textSource: 'texto_do_arquivo', blocks: famBlocks, ignoredFields: [] },
    { key: 'rotina_escola', order: 2, name: 'Rotina Escolar (professor)', description: 'teste', recipient: 'escola', file: 'escola.docx', source_type: 'docx', sha256: sha(docx), textSource: 'texto_do_arquivo', blocks: schBlocks, ignoredFields: [] },
  ] }));
  return zip.generateAsync({ type: 'nodebuffer' });
}
async function install(buf) {
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: 'application/zip' }), 'Documentos_oficiais.zip');
  return api('POST', '/api/forms/official/install', undefined, { form: fd });
}
async function waitOutput(responseId) {
  for (let i = 0; i < 160; i++) {
    const r = ok(await api('GET', `/api/forms/responses/${responseId}`));
    if (r.outputs.length) return r;
    await wait(250);
  }
  throw new Error('documento preenchido não foi gerado automaticamente');
}

console.log('E2E — documentos oficiais, família e escola, relatório final');

await step('1. Cadastro da criança', async () => {
  await db('INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3)', ['oficial@clinica.com', 'Paula Andrade', await bcrypt.hash('senhaOficial123', 10)]);
  ok(await api('POST', '/api/auth/login', { email: 'oficial@clinica.com', password: 'senhaOficial123' }));
  S.p = ok(await api('POST', '/api/patients', { name: 'Helena Souza Prado', birthDate: '2018-07-09', sex: 'Feminino', school: 'Escola Girassol', guardians: [{ name: 'Marta Prado', relation: 'Mãe', phone: '(19) 98888-1111' }], consentAi: { granted: true } }), 201);
});

await step('Instalação dos documentos oficiais: validada, idempotente e protegida contra alteração', async () => {
  const bad = await install(await makePack({ tamper: true }));
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /integridade/);
  const r = ok(await install(await makePack()), 201);
  assert.deepEqual(r.documents.map((d) => d.action), ['instalado', 'instalado']);
  const again = ok(await install(await makePack()), 201);
  assert.deepEqual(again.documents.map((d) => d.action), ['sem_alteracao', 'sem_alteracao']);
  const lib = ok(await api('GET', '/api/forms/library'));
  assert.equal(lib.length, 2);
  S.famT = lib.find((t) => t.officialKey === 'rotina_familia');
  assert.equal(S.famT.current.status, 'aprovado');
  assert.equal((await api('PATCH', `/api/forms/library/${S.famT.id}`, { status: 'arquivado' })).status, 409);
  assert.equal((await api('POST', `/api/forms/versions/${S.famT.current.id}/revise`)).status, 409);
  const up = await makePack({ change: true });
  const upd = ok(await install(up), 201);
  assert.equal(upd.documents.find((d) => d.key === 'rotina_familia').action, 'atualizado');
  assert.equal(upd.documents.find((d) => d.key === 'rotina_escola').action, 'sem_alteracao');
  assert.equal(ok(await api('GET', '/api/forms/library')).length, 2, 'atualizar não duplica documentos');
});

await step('2. Seleção de dois dos documentos oficiais, cada um com seu destinatário', async () => {
  const av = ok(await api('GET', '/api/forms/available'));
  assert.equal(av.length, 2);
  S.fam = av.find((a) => a.recipient === 'familia');
  S.esc = av.find((a) => a.recipient === 'escola');
  assert.ok(S.fam.official && S.esc.official);
});

await step('3. Links individuais para a mãe e para a escola', async () => {
  const f = ok(await api('POST', `/api/forms/patients/${S.p.id}/requests`, { versionIds: [S.fam.version_id], recipient: 'familia', respondent: { name: 'Marta Prado', relation: 'Mãe' } }), 201);
  const e = ok(await api('POST', `/api/forms/patients/${S.p.id}/requests`, { versionIds: [S.esc.version_id], recipient: 'escola', respondent: { name: '', relation: 'Professor(a)' } }), 201);
  S.tf = tokenOf(f.link); S.te = tokenOf(e.link);
  assert.notEqual(S.tf, S.te);
  assert.ok(!f.link.includes('Helena') && !e.link.includes('Helena'));
});

await step('4. Preenchimento pelo celular: só os documentos do destinatário, dados já conhecidos preenchidos, salvamento automático e obrigatórias validadas', async () => {
  const pf = ok(await pub(S.tf, 'GET'));
  assert.equal(pf.recipient, 'familia');
  assert.equal(pf.forms.length, 1);
  assert.equal(pf.forms[0].name, 'Rotina Sensorial (cuidador)');
  const blocks = pf.forms[0].blocks;
  assert.ok(!blocks.some((b) => /examinador|Pontuação/.test(b.text)), 'itens da terapeuta não aparecem para a mãe');
  const byText = (t) => blocks.find((b) => b.text === t);
  assert.equal(pf.forms[0].answers[byText('Nome da criança:').id], 'Helena Souza Prado');
  assert.equal(pf.forms[0].answers[byText('Data de nascimento:').id], '2018-07-09');
  assert.equal(pf.forms[0].answers[byText('Sexo:').id], 'sexo_f', 'sexo pré-preenchido pela alternativa correspondente');
  ok(await pub(S.tf, 'POST', '/consent', { accepted: true, name: 'Marta Prado', relation: 'Mãe' }));
  const vid = pf.forms[0].id;
  const items = blocks.filter((b) => b.number);
  ok(await pub(S.tf, 'PATCH', `/forms/${vid}`, { answers: { [items[0].id]: '4', [items[1].id]: '2' } }));
  const miss = await pub(S.tf, 'POST', `/forms/${vid}/submit`);
  assert.equal(miss.status, 400);
  assert.match(miss.body.error, /obrigatórias: 3/);
  const back = ok(await pub(S.tf, 'GET'));
  assert.equal(back.forms[0].answers[items[0].id], '4', 'retomar depois mantém as respostas');
  S.comment = 'Fica muito agitada em festas de aniversário e pede para ir embora cedo, principalmente quando há música alta.';
  ok(await pub(S.tf, 'PATCH', `/forms/${vid}`, { answers: { [items[2].id]: '3', [byText('Comentários:').id]: S.comment } }));
  S.famItems = items;

  const pe = ok(await pub(S.te, 'GET'));
  assert.equal(pe.recipient, 'escola');
  assert.equal(pe.forms.length, 1);
  assert.equal(pe.forms[0].name, 'Rotina Escolar (professor)');
  ok(await pub(S.te, 'POST', '/consent', { accepted: true, name: 'Prof. Renata', relation: 'Professor(a)' }));
  const eb = pe.forms[0].blocks;
  const q1 = eb.find((b) => b.text === 'Permanece sentado durante a roda');
  const q2 = eb.find((b) => b.text === 'Usa o banheiro sem ajuda');
  S.esc1 = q1; S.esc2 = q2;
  ok(await pub(S.te, 'PATCH', `/forms/${pe.forms[0].id}`, { answers: { [q1.id]: q1.options.find((o) => o.label === 'NÃO').value, [q2.id]: q2.options.find((o) => o.label === 'SIM').value, [eb.find((b) => /Observações/.test(b.text)).id]: 'Levanta-se várias vezes durante a roda de conversa.' } }));
  S.escVid = pe.forms[0].id; S.famVid = vid;
});

await step('5. Recebimento: envio concluído pela família e pela escola', async () => {
  ok(await pub(S.tf, 'POST', `/forms/${S.famVid}/submit`));
  ok(await pub(S.te, 'POST', `/forms/${S.escVid}/submit`));
  const list = ok(await api('GET', `/api/forms/patients/${S.p.id}/requests`));
  assert.equal(list.length, 2);
  assert.ok(list.every((r) => r.status === 'concluido'));
  S.famResp = list.find((r) => r.recipient === 'familia').forms[0].response_id;
  S.escResp = list.find((r) => r.recipient === 'escola').forms[0].response_id;
});

await step('6. Documento original preenchido automaticamente, cada resposta no campo certo, auditoria feita no arquivo', async () => {
  const r = await waitOutput(S.famResp);
  const o = r.outputs[0];
  assert.notEqual(o.audit_status, 'erro_documento', JSON.stringify(o.technical?.problems));
  const file = await api('GET', `/api/forms/outputs/${o.id}/download`, undefined, { raw: true });
  const form = (await PDFDocument.load(file.buffer)).getForm();
  assert.equal(form.getTextField('crianca_nome').getText(), 'Helena Souza Prado');
  assert.deepEqual(['nasc_dia', 'nasc_mes', 'nasc_ano'].map((n) => form.getTextField(n).getText()), ['09', '07', '18']);
  assert.equal(form.getCheckBox('sexo_f').isChecked(), true);
  assert.equal(form.getCheckBox('sexo_m').isChecked(), false);
  assert.equal(form.getTextField('examinador').getText(), 'Paula Andrade', 'nome da examinadora vem do cadastro da terapeuta');
  assert.deepEqual(['item_1', 'item_2', 'item_3'].map((n) => form.getRadioGroup(n).getSelected()), ['4', '2', '3']);
  const l1 = form.getTextField('com_1').getText();
  const l2 = form.getTextField('com_2').getText();
  assert.ok(l1.length <= 30 && l1.length > 0, 'primeira linha respeita a largura do campo');
  assert.equal(`${l1} ${l2}`, S.comment, 'comentário dividido entre as linhas sem perder nada');
  assert.equal(form.getTextField('pontuacao').getText() || '', '', 'campo da terapeuta não é tocado');
  assert.ok(o.technical.checks.find((c) => /campo correto/.test(c.name)).ok);

  const re = await waitOutput(S.escResp);
  const eo = re.outputs[0];
  assert.notEqual(eo.audit_status, 'erro_documento', JSON.stringify(eo.technical?.problems));
  const ef = await api('GET', `/api/forms/outputs/${eo.id}/download`, undefined, { raw: true });
  const vals = (await readDocxForm(ef.buffer)).values;
  assert.equal(vals[S.esc1.options.find((x) => x.label === 'NÃO').value], true);
  assert.equal(vals[S.esc1.options.find((x) => x.label === 'SIM').value], false);
  assert.equal(vals[S.esc2.options.find((x) => x.label === 'SIM').value], true);
  assert.ok(Object.values(vals).includes('Helena Souza Prado'));
  S.famOut = o; S.escOut = eo;
});

await step('7. Integração ao prontuário: respostas, quem respondeu e status por documento', async () => {
  const list = ok(await api('GET', `/api/forms/patients/${S.p.id}/requests`));
  const fam = list.find((r) => r.recipient === 'familia');
  assert.equal(fam.respondent.name, 'Marta Prado');
  assert.equal(fam.forms[0].answered, fam.forms[0].questions);
  assert.ok(fam.forms[0].output);
  const esc = list.find((r) => r.recipient === 'escola');
  assert.equal(esc.respondent.relation, 'Professor(a)');
  const resp = ok(await api('GET', `/api/forms/responses/${S.famResp}`));
  assert.ok(resp.response.history.some((h) => h.action === 'enviado' && h.by === 'responsavel'));
});

await step('8. Relatório final usa as respostas como relato (pseudonimizado, sem virar conclusão clínica)', async () => {
  const rep = ok(await api('POST', '/api/reports', { patient_id: S.p.id, kind: 'avaliacao_inicial', assessment_date: '2026-12-15' }), 201);
  const full = ok(await api('GET', `/api/reports/${rep.id}`));
  assert.equal(full.questionnaires.length, 2);
  const before = fs.existsSync(process.env.MOCK_LOG) ? fs.readFileSync(process.env.MOCK_LOG, 'utf8').length : 0;
  const res = await api('POST', `/api/reports/${rep.id}/generate`, {}, { raw: true });
  assert.equal(res.status, 200);
  const sent = fs.readFileSync(process.env.MOCK_LOG, 'utf8').slice(before);
  assert.match(sent, /Questionários respondidos pela família e pela escola/);
  assert.match(sent, /não avaliação clínica/);
  assert.match(sent, /Tapa os ouvidos com barulhos altos, como liquidificador\. → Sempre/);
  assert.match(sent, /Permanece sentado durante a roda → NÃO/);
  assert.match(sent, /festas de aniversário/);
  for (const n of ['Helena', 'Prado', 'Marta', 'Renata', 'Girassol', '2018-07-09']) assert.ok(!sent.includes(n), `dado pessoal enviado à IA: ${n}`);
  S.report = rep;
});

await step('9. Revisão da terapeuta (correção separada) e exportação final', async () => {
  const item2 = S.famItems[1];
  ok(await api('PUT', `/api/forms/responses/${S.famResp}/edits/${item2.id}`, { value: '3', reason: 'Mãe corrigiu por telefone' }));
  const out = ok(await api('POST', `/api/forms/responses/${S.famResp}/outputs`), 201);
  const file = await api('GET', `/api/forms/outputs/${out.id}/download`, undefined, { raw: true });
  assert.equal((await PDFDocument.load(file.buffer)).getForm().getRadioGroup('item_2').getSelected(), '3');
  const r = ok(await api('GET', `/api/forms/responses/${S.famResp}`));
  assert.equal(r.response.answers[item2.id], '2', 'resposta original da mãe é preservada');
  const ap = await api('POST', `/api/forms/outputs/${out.id}/approve`, { reviewed: true });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  const list = ok(await api('GET', `/api/forms/patients/${S.p.id}/requests`));
  const zipRes = await api('GET', `/api/forms/requests/${list.find((x) => x.recipient === 'familia').id}/zip`, undefined, { raw: true });
  const zip = await JSZip.loadAsync(zipRes.buffer);
  const names = Object.keys(zip.files);
  assert.ok(names.some((n) => n.endsWith('.pdf')) && names.some((n) => n.endsWith('Auditoria.txt')) && names.some((n) => n.endsWith('Respostas.txt')));
  const respTxt = await zip.file(names.find((n) => n.endsWith('Respostas.txt'))).async('string');
  assert.match(respTxt, /Correção da terapeuta: Frequentemente \(3\) \(motivo: Mãe corrigiu por telefone\)/);
});

await step('Avaliação antiga preenchida no formulário: importação lê as respostas dos campos e liga às perguntas', async () => {
  const doc = await PDFDocument.load(S.pdfBuf);
  const f = doc.getForm();
  f.getTextField('crianca_nome').setText('Helena Souza Prado');
  f.getRadioGroup('item_1').select('3');
  f.getRadioGroup('item_3').select('1');
  f.getTextField('com_1').setText('Evita festas barulhentas.');
  const buf = Buffer.from(await doc.save());
  const fd = new FormData();
  fd.append('files', new Blob([buf], { type: 'application/pdf' }), 'avaliacao_antiga_helena.pdf');
  const up = ok(await api('POST', '/api/imports', undefined, { form: fd }), 201);
  let imp;
  for (let i = 0; i < 160; i++) { imp = ok(await api('GET', `/api/imports/${up[0].id}`)); if (imp.status !== 'processando') break; await wait(250); }
  const text = imp.lines.join('\n');
  assert.match(text, /RESPOSTAS PREENCHIDAS NO FORMULÁRIO — Rotina Sensorial \(cuidador\)/);
  assert.match(text, /1\. Tapa os ouvidos com barulhos altos, como liquidificador\. → Frequentemente \(3\)/);
  assert.match(text, /3\. Recusa alimentos com texturas misturadas\. → Nunca \(1\)/);
  assert.match(text, /Comentários: → Evita festas barulhentas\./);
  assert.ok(!/Procura balançar o corpo quando está sentada\. →/.test(text), 'item sem resposta não aparece como respondido');
});

await step('Exclusão definitiva da criança leva junto importações, questionários e relatórios (nada sobra com os dados dela)', async () => {
  const fd = new FormData();
  fd.append('patient_id', S.p.id);
  fd.append('files', new Blob([Buffer.from('Avaliação de Helena Souza Prado. Observações da sessão com a criança.\nBrinca no balanço com prazer.')], { type: 'text/plain' }), 'helena.txt');
  const up = ok(await api('POST', '/api/imports', undefined, { form: fd }), 201);
  for (let i = 0; i < 80; i++) { const x = ok(await api('GET', `/api/imports/${up[0].id}`)); if (x.status !== 'processando') break; await wait(250); }
  ok(await api('DELETE', `/api/patients/${S.p.id}`, { confirm: 'Helena Souza Prado' }));
  const left = await db('SELECT (SELECT count(*) FROM imports WHERE patient_id=$1)::int imp, (SELECT count(*) FROM form_requests WHERE patient_id=$1)::int req, (SELECT count(*) FROM reports WHERE patient_id=$1)::int rep', [S.p.id]);
  assert.deepEqual(left[0], { imp: 0, req: 0, rep: 0 });
  assert.equal((await api('GET', `/api/imports/${up[0].id}`)).status, 404);
});

console.log(`\n${passed} etapas OK`);
