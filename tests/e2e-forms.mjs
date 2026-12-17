// Teste ponta a ponta do módulo de questionários para os responsáveis (servidor com AI_PROVIDER=mock).
// Os documentos de teste são gerados aqui (PDF preenchível e Word com controles de conteúdo) — nenhum documento real é usado.
import assert from 'node:assert/strict';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';

const BASE = process.env.BASE || 'http://localhost:3101';
let cookie = '';
let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.stack?.split('\n').slice(0, 5).join('\n    ')}`); process.exitCode = 1; throw e; }
};
async function api(method, url, body, { form, anon = false, raw = false } = {}) {
  const h = { 'X-Requested-With': 'to-app', ...(cookie && !anon ? { cookie } : {}) };
  let payload;
  if (form) payload = form; else if (body !== undefined) { h['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + url, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie');
  if (sc && !anon) cookie = sc.split(';')[0];
  if (raw) return { status: res.status, buffer: Buffer.from(await res.arrayBuffer()), headers: res.headers };
  const txt = await res.text();
  let json; try { json = JSON.parse(txt); } catch { json = txt; }
  return { status: res.status, body: json };
}
const ok = (r, code = 200) => { assert.equal(r.status, code, JSON.stringify(r.body).slice(0, 600)); return r.body; };
const db = async (sql, params) => { const c = new pg.Client({ connectionString: process.env.DATABASE_URL }); await c.connect(); try { return (await c.query(sql, params)).rows; } finally { await c.end(); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const S = {};

// ---------------------------------------------------------------- documentos sintéticos
const LINES = [
  [1, 780, 'QUESTIONÁRIO DE TESTE'],
  [1, 755, 'Responda pensando nas últimas semanas; marque de 1 (nunca) a 5 (sempre).'],
  [1, 720, 'Nome da criança:', { text: 'nome', x: 200, w: 300 }],
  [1, 695, 'Ano da avaliação:', { text: 'ano', x: 200, w: 60, max: 4 }],
  [1, 660, '1. Tapa os ouvidos com barulhos altos (liquidificador, secador).', { radio: 'item_1', x: 400 }],
  [1, 635, '2. Gosta de balanço, ainda que tenha medo.', { radio: 'item_2', x: 400 }],
  [1, 610, '3. Descreva a rotina da manhã:', { text: 'rotina', x: 220, w: 330 }],
  [1, 585, '4. Usa óculos?', { check: 'oculos', x: 220 }],
  [1, 540, 'Pontuação total:', { text: 'pontuacao', x: 200, w: 60 }],
  [2, 780, 'ALIMENTAÇÃO'],
  [2, 750, '5. Come sozinho(a), sem ajuda.', { radio: 'item_5', x: 400 }],
];
async function makePdf({ prefilled = false } = {}) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = [doc.addPage([595, 842]), doc.addPage([595, 842])];
  const form = doc.getForm();
  for (const [pg, y, text, f] of LINES) {
    const page = pages[pg - 1];
    page.drawText(text, { x: 50, y, size: 11, font });
    if (!f) continue;
    if (f.text) { const t = form.createTextField(f.text); if (f.max) t.setMaxLength(f.max); t.addToPage(page, { x: f.x, y: y - 4, width: f.w, height: 16, font }); if (prefilled && f.text === 'nome') t.setText('Outra Criança Antiga'); }
    if (f.radio) { const g = form.createRadioGroup(f.radio); for (let i = 1; i <= 5; i++) g.addOptionToPage(String(i), page, { x: f.x + (i - 1) * 30, y: y - 3, width: 13, height: 13 }); if (prefilled) g.select('3'); }
    if (f.check) { const c = form.createCheckBox(f.check); c.addToPage(page, { x: f.x, y: y - 3, width: 13, height: 13 }); }
  }
  return Buffer.from(await doc.save());
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
let sdtId = 100;
const run = (t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`;
const cb = (alias) => `<w:sdt><w:sdtPr><w:alias w:val="${alias}"/><w:tag w:val="${alias}"/><w:id w:val="${sdtId++}"/><w14:checkbox><w14:checked w14:val="0"/><w14:checkedState w14:val="2612" w14:font="MS Gothic"/><w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox></w:sdtPr><w:sdtContent><w:r><w:rPr><w:rFonts w:ascii="MS Gothic" w:hAnsi="MS Gothic"/></w:rPr><w:t>☐</w:t></w:r></w:sdtContent></w:sdt>`;
const tx = (alias) => `<w:sdt><w:sdtPr><w:alias w:val="${alias}"/><w:id w:val="${sdtId++}"/><w:showingPlcHdr/><w:text/></w:sdtPr><w:sdtContent><w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:t>Clique aqui para digitar texto.</w:t></w:r></w:sdtContent></w:sdt>`;
const cell = (inner) => `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p>${inner}</w:p></w:tc>`;
async function makeDocx() {
  const rows = [
    `<w:tr>${cell(run('ITEM'))}${cell(run('SIM'))}${cell(run('NÃO'))}${cell(run('OBSERVAÇÕES'))}</w:tr>`,
    `<w:tr>${cell(run('Escova os dentes sozinho'))}${cell(cb('Escova os dentes sozinho - SIM'))}${cell(cb('Escova os dentes sozinho - NÃO'))}${cell(run('Obs.: ') + tx('Obs escova'))}</w:tr>`,
    `<w:tr>${cell(run('Veste a camiseta, com ajuda'))}${cell(cb('Veste a camiseta, com ajuda - SIM'))}${cell(cb('Veste a camiseta, com ajuda - NÃO'))}${cell(run('Obs.: ') + tx('Obs camiseta'))}</w:tr>`,
  ].join('');
  const body = `<w:p>${run('AVALIAÇÃO DE ROTINA – TESTE')}</w:p><w:p>${run('NOME: ')}${tx('Nome')}</w:p><w:p>${run('Marque SIM ou NÃO para cada item.')}</w:p><w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl><w:p>${run('Fim do documento.')}</w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body}</w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function uploadDoc(buf, filename, mime, fields = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', new Blob([buf], { type: mime }), filename);
  return ok(await api('POST', '/api/forms/library', undefined, { form: fd }), 201);
}
async function waitVersion(id) {
  for (let i = 0; i < 240; i++) {
    const v = ok(await api('GET', `/api/forms/versions/${id}`));
    if (v.status !== 'processando') return v;
    await wait(250);
  }
  throw new Error('documento não processou');
}
const pub = (token, method, sub = '', body) => api(method, `/api/public/f/${token}${sub}`, body, { anon: true });
const tokenOf = (link) => link.split('/formulario/')[1];
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

console.log('E2E — questionários para os responsáveis');

await step('Conta e crianças cadastradas', async () => {
  await db('INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3)', ['forms@clinica.com', 'Carla Mendes', await bcrypt.hash('senhaForms123', 10)]);
  ok(await api('POST', '/api/auth/login', { email: 'forms@clinica.com', password: 'senhaForms123' }));
  S.bia = ok(await api('POST', '/api/patients', { name: 'Beatriz Teste Lima', birthDate: '2019-03-15', guardians: [{ name: 'Rosa Lima', relation: 'mãe', phone: '(19) 99999-0000' }], consentAi: { granted: true } }), 201);
  S.leo = ok(await api('POST', '/api/patients', { name: 'Leonardo Outro', birthDate: '2018-01-01' }), 201);
});

await step('PDF preenchível (já com respostas de outra criança) entra na biblioteca e é processado', async () => {
  S.pdfBuf = await makePdf({ prefilled: true });
  const r = await uploadDoc(S.pdfBuf, 'Questionario_teste.pdf', 'application/pdf', { name: 'Questionário de teste', description: 'Perfil de teste' });
  S.pdfV = await waitVersion(r.version_id);
  assert.equal(S.pdfV.status, 'conferencia', JSON.stringify(S.pdfV.processing));
  assert.equal(S.pdfV.inventory.length, 8);
  assert.equal(S.pdfV.pageCount, 2);
  assert.equal(S.pdfV.originalHadAnswers, true);
});

await step('Extração literal: todos os textos, perguntas e alternativas, sem alterar vírgulas', async () => {
  const v = S.pdfV;
  const texts = v.blocks.map((b) => (b.number ? `${b.number}. ${b.text}` : b.text));
  for (const [, , t] of LINES) assert.ok(texts.includes(t), `faltou: ${t}`);
  const q2 = v.blocks.find((b) => b.number === '2');
  assert.equal(q2.text, 'Gosta de balanço, ainda que tenha medo.');
  assert.deepEqual(q2.options.map((o) => o.value), ['1', '2', '3', '4', '5']);
  assert.ok(v.blocks.filter((b) => b.type !== 'texto_terapeuta').every((b) => b.verified), 'textos não verificados');
  assert.equal(v.audit.fieldsMapped, 8);
  assert.equal(v.audit.errors, 0, JSON.stringify(v.audit.issues));
  const pont = v.blocks.find((b) => b.binding.field === 'pontuacao');
  assert.equal(pont.audience, 'terapeuta');
});

await step('Original preservado e cópia de trabalho com todos os campos limpos', async () => {
  const orig = await api('GET', `/api/forms/versions/${S.pdfV.id}/file/original`, undefined, { raw: true });
  assert.ok(orig.buffer.equals(S.pdfBuf), 'original alterado');
  const blank = await api('GET', `/api/forms/versions/${S.pdfV.id}/file/blank`, undefined, { raw: true });
  const f = (await PDFDocument.load(blank.buffer)).getForm();
  assert.equal(f.getTextField('nome').getText() || '', '');
  assert.equal(f.getRadioGroup('item_1').getSelected() || '', '');
  const img = await api('GET', `/api/forms/versions/${S.pdfV.id}/pages/1`, undefined, { raw: true });
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
});

await step('Aprovação bloqueada até a conferência página a página', async () => {
  const r = await api('POST', `/api/forms/versions/${S.pdfV.id}/approve`);
  assert.equal(r.status, 409);
  assert.ok(r.body.blockers.some((b) => /conferid/.test(b)));
  const avail = ok(await api('GET', '/api/forms/available'));
  assert.equal(avail.length, 0, 'documento não conferido não pode ficar disponível');
});

await step('Correção da terapeuta é registrada e alimenta o aprendizado controlado', async () => {
  const b = S.pdfV.blocks.find((x) => x.number === '3');
  const r = ok(await api('PUT', `/api/forms/versions/${S.pdfV.id}/blocks/${b.id}`, { ...b, answer_type: 'texto_longo' }));
  assert.equal(r.block.answer_type, 'texto_longo');
  const l = await db('SELECT kind FROM form_learning');
  assert.ok(l.some((x) => x.kind === 'classificacao'));
});

await step('Páginas conferidas → documento aprovado e imutável', async () => {
  for (const p of S.pdfV.pages) ok(await api('POST', `/api/forms/versions/${S.pdfV.id}/pages/${p.index}/confirm`, { confirmed: true }));
  ok(await api('POST', `/api/forms/versions/${S.pdfV.id}/approve`));
  const v = ok(await api('GET', `/api/forms/versions/${S.pdfV.id}`));
  assert.equal(v.status, 'aprovado');
  const b = v.blocks[0];
  assert.equal((await api('PUT', `/api/forms/versions/${S.pdfV.id}/blocks/${b.id}`, { ...b, text: 'alterado' })).status, 409);
  S.pdfV = v;
});

await step('Word com controles de conteúdo entra na biblioteca, é conferido e aprovado', async () => {
  S.docxBuf = await makeDocx();
  const r = await uploadDoc(S.docxBuf, 'Rotina_teste.docx', DOCX);
  let v = await waitVersion(r.version_id);
  assert.equal(v.status, 'conferencia', JSON.stringify(v.processing));
  assert.equal(v.inventory.length, 7);
  assert.equal(v.audit.errors, 0, JSON.stringify(v.audit.issues));
  const item = v.blocks.find((b) => b.text === 'Veste a camiseta, com ajuda');
  assert.equal(item.binding.kind, 'checkboxes');
  assert.deepEqual(item.options.map((o) => o.label), ['SIM', 'NÃO']);
  for (const p of v.pages) ok(await api('POST', `/api/forms/versions/${v.id}/pages/${p.index}/confirm`, { confirmed: true }));
  ok(await api('POST', `/api/forms/versions/${v.id}/approve`));
  v = ok(await api('GET', `/api/forms/versions/${v.id}`));
  S.docxV = v;
  const pc = ok(await api('GET', `/api/forms/versions/${v.id}/page-count`));
  assert.ok(pc.pages >= 1);
});

await step('Seleção por criança: só o PDF é enviado; nada vem pré-selecionado', async () => {
  const avail = ok(await api('GET', '/api/forms/available'));
  assert.equal(avail.length, 2);
  const r = ok(await api('POST', `/api/forms/patients/${S.bia.id}/requests`, { versionIds: [S.pdfV.id], respondent: { name: 'Rosa Lima', relation: 'mãe' }, days: 10 }), 201);
  assert.match(r.link, /\/formulario\/[A-Za-z0-9_-]{40,}$/);
  S.req = r; S.token = tokenOf(r.link);
  const rows = await db('SELECT token_hash, data FROM form_requests');
  assert.ok(!rows[0].token_hash.includes(S.token) && rows[0].token_hash.length === 64, 'o token não pode ser guardado');
  assert.ok(!r.link.includes('Beatriz') && !r.link.includes(S.bia.id), 'sem dados pessoais na URL');
  assert.equal((await api('POST', `/api/forms/patients/${S.bia.id}/requests`, { versionIds: [] })).status, 400);
});

await step('Página dos responsáveis: só as avaliações selecionadas, sem itens da terapeuta nem dados técnicos', async () => {
  const d = ok(await pub(S.token, 'GET'));
  assert.equal(d.child, 'Beatriz');
  assert.equal(d.forms.length, 1);
  assert.equal(d.forms[0].name, 'Questionário de teste');
  const s = JSON.stringify(d);
  assert.ok(!/Pontuação total/.test(s), 'item da terapeuta exposto');
  assert.ok(!/item_1|binding|pontuacao/.test(s), 'dados técnicos expostos');
  assert.ok(!/Rotina_teste|AVALIAÇÃO DE ROTINA/.test(s), 'avaliação não selecionada exposta');
  assert.equal(d.consent, null);
  const nome = d.forms[0].blocks.find((b) => b.text === 'Nome da criança:');
  assert.equal(d.forms[0].answers[nome.id], 'Beatriz Teste Lima', 'identificação deveria vir do cadastro');
  S.blocks = d.forms[0].blocks;
  const byNum = (n) => S.blocks.find((b) => b.number === n).id;
  S.q = { nome: nome.id, ano: S.blocks.find((b) => b.text === 'Ano da avaliação:').id, q1: byNum('1'), q2: byNum('2'), q3: byNum('3'), q4: byNum('4'), q5: byNum('5') };
  assert.equal(S.blocks.find((b) => b.id === S.q.q3).answer_type, 'texto_longo');
});

await step('Ciência LGPD obrigatória antes de responder', async () => {
  assert.equal((await pub(S.token, 'PATCH', `/forms/${S.pdfV.id}`, { answers: { [S.q.q1]: '4' } })).status, 409);
  assert.equal((await pub(S.token, 'POST', '/consent', { accepted: false, name: 'Rosa' })).status, 400);
  ok(await pub(S.token, 'POST', '/consent', { accepted: true, name: 'Rosa Lima', relation: 'Mãe' }));
});

await step('Salvamento automático, retomada depois e validação de alternativas', async () => {
  ok(await pub(S.token, 'PATCH', `/forms/${S.pdfV.id}`, { answers: { [S.q.q1]: '4', [S.q.q3]: 'Acorda às 7h, toma café e vai para a escola.' } }));
  assert.equal((await pub(S.token, 'PATCH', `/forms/${S.pdfV.id}`, { answers: { [S.q.q2]: '9' } })).status, 400);
  const d = ok(await pub(S.token, 'GET'));
  assert.equal(d.forms[0].answers[S.q.q1], '4');
  assert.equal(d.forms[0].status, 'em_andamento');
  const dash = ok(await api('GET', '/api/forms/dashboard'));
  assert.equal(dash.counts.inProgress, 1);
  assert.equal(dash.counts.forms, 1);
});

await step('Envio pelos responsáveis conclui o questionário e dispara a análise', async () => {
  ok(await pub(S.token, 'PATCH', `/forms/${S.pdfV.id}`, { answers: { [S.q.q2]: '2', [S.q.q4]: true, [S.q.q5]: '5', [S.q.ano]: '2026' } }));
  const r = ok(await pub(S.token, 'POST', `/forms/${S.pdfV.id}/submit`));
  assert.equal(r.allDone, true);
  assert.equal((await pub(S.token, 'PATCH', `/forms/${S.pdfV.id}`, { answers: { [S.q.q1]: '1' } })).status, 409);
  const reqs = ok(await api('GET', `/api/forms/patients/${S.bia.id}/requests`));
  assert.equal(reqs[0].status, 'concluido');
  S.resp = reqs[0].forms[0].response_id;
  for (let i = 0; i < 40; i++) { const x = ok(await api('GET', `/api/forms/responses/${S.resp}`)); if (x.response.analysis) { S.analysis = x.response.analysis; break; } await wait(150); }
  assert.ok(S.analysis, 'análise não executada');
});

await step('Documento ORIGINAL preenchido e auditado sobre o arquivo exportado → APROVADO', async () => {
  const o = ok(await api('POST', `/api/forms/responses/${S.resp}/outputs`), 201);
  assert.equal(o.audit_status, 'aprovado', JSON.stringify({ checks: o.technical.checks, problems: o.technical.problems, intel: o.intelligent }));
  assert.ok(o.technical.checks.every((c) => c.ok));
  const file = await api('GET', `/api/forms/outputs/${o.id}/download`, undefined, { raw: true });
  const doc = await PDFDocument.load(file.buffer);
  const f = doc.getForm();
  assert.equal(f.getTextField('nome').getText(), 'Beatriz Teste Lima');
  assert.equal(f.getRadioGroup('item_1').getSelected(), '4');
  assert.equal(f.getRadioGroup('item_2').getSelected(), '2');
  assert.equal(f.getRadioGroup('item_5').getSelected(), '5');
  assert.equal(f.getCheckBox('oculos').isChecked(), true);
  assert.equal(f.getTextField('pontuacao').getText() || '', '', 'campo da terapeuta não pode receber resposta dos pais');
  assert.equal(doc.getPageCount(), 2);
  S.out1 = o;
});

await step('Correção da terapeuta fica separada da resposta original e gera nova versão do documento', async () => {
  ok(await api('PUT', `/api/forms/responses/${S.resp}/edits/${S.q.q2}`, { value: '3', reason: 'Confirmado por telefone' }));
  const x = ok(await api('GET', `/api/forms/responses/${S.resp}`));
  assert.equal(x.response.answers[S.q.q2], '2', 'resposta original alterada');
  assert.equal(x.response.edits[S.q.q2].value, '3');
  assert.ok(x.response.history.some((h) => h.action === 'correcao'));
  const o = ok(await api('POST', `/api/forms/responses/${S.resp}/outputs`), 201);
  assert.equal(o.seq, S.out1.seq + 1);
  const doc = await PDFDocument.load((await api('GET', `/api/forms/outputs/${o.id}/download`, undefined, { raw: true })).buffer);
  assert.equal(doc.getForm().getRadioGroup('item_2').getSelected(), '3');
  const row = o.technical.rows.find((r) => r.block === S.q.q2);
  assert.ok(row.edited && row.original);
  const old = await api('GET', `/api/forms/outputs/${S.out1.id}/download`, undefined, { raw: true });
  assert.equal(old.status, 200, 'versão anterior deve ser preservada');
  ok(await api('POST', `/api/forms/outputs/${o.id}/approve`, {}));
  S.out2 = o;
});

await step('Documentos organizados no prontuário da criança (sem sobrescrever)', async () => {
  const files = ok(await api('GET', `/api/patients/${S.bia.id}/files`));
  const mine = files.filter((f) => f.source === 'questionario');
  assert.equal(mine.length, S.out2.seq, 'uma cópia por versão gerada (inclui a automática do envio)');
  assert.ok(mine.every((f) => /Questionário de teste/.test(f.filename) && /Beatriz/.test(f.filename)));
  ok(await api('DELETE', `/api/patients/${S.bia.id}/files/${mine[0].id}`));
  const again = await api('GET', `/api/forms/outputs/${S.out2.id}/download`, undefined, { raw: true });
  assert.equal(again.status, 200, 'o arquivo auditado não pode sumir do histórico do questionário');
});

await step('Exportação ZIP completa com documento, auditoria e respostas', async () => {
  const z = await api('GET', `/api/forms/requests/${S.req.id}/zip`, undefined, { raw: true });
  assert.equal(z.status, 200);
  const zip = await JSZip.loadAsync(z.buffer);
  const names = Object.keys(zip.files);
  assert.ok(names.some((n) => n.endsWith('.pdf')), names.join(','));
  const aud = await zip.file(names.find((n) => n.endsWith('Auditoria.txt'))).async('string');
  assert.match(aud, /APROVADO/);
  assert.match(aud, /Documento original preservado/);
  const resp = await zip.file(names.find((n) => n.endsWith('Respostas.txt'))).async('string');
  assert.match(resp, /Correção da terapeuta/);
});

await step('Erro no documento: resposta maior que o campo → ERRO DE DOCUMENTO, não aprovável', async () => {
  const r = ok(await api('POST', `/api/forms/patients/${S.leo.id}/requests`, { versionIds: [S.pdfV.id] }), 201);
  const t = tokenOf(r.link);
  ok(await pub(t, 'POST', '/consent', { accepted: true, name: 'Pai do Leo' }));
  ok(await pub(t, 'PATCH', `/forms/${S.pdfV.id}`, { answers: { [S.q.ano]: '2026 e 2027', [S.q.q1]: '1', [S.q.q3]: 'Ele CONTRADIZ o item anterior.' } }));
  ok(await pub(t, 'POST', `/forms/${S.pdfV.id}/submit`));
  const reqs = ok(await api('GET', `/api/forms/patients/${S.leo.id}/requests`));
  const o = ok(await api('POST', `/api/forms/responses/${reqs[0].forms[0].response_id}/outputs`), 201);
  assert.equal(o.audit_status, 'erro_documento');
  assert.ok(o.technical.problems.some((p) => /limite do campo/.test(p.text)));
  assert.equal((await api('POST', `/api/forms/outputs/${o.id}/approve`, { reviewed: true })).status, 409);
  S.leoResp = reqs[0].forms[0].response_id;
  S.leoReq = reqs[0];
});

await step('Pendências: respostas incompletas e divergência apontadas → PENDENTE DE REVISÃO', async () => {
  ok(await api('PUT', `/api/forms/responses/${S.leoResp}/edits/${S.q.ano}`, { value: '2026', reason: 'Ano correto' }));
  const o = ok(await api('POST', `/api/forms/responses/${S.leoResp}/outputs`), 201);
  assert.equal(o.audit_status, 'pendente_revisao', JSON.stringify(o.technical.checks));
  assert.ok(o.unanswered > 0);
  assert.ok(o.intelligent.issues.some((i) => i.category === 'divergencia'));
  assert.equal((await api('POST', `/api/forms/outputs/${o.id}/approve`, {})).status, 409);
  ok(await api('POST', `/api/forms/outputs/${o.id}/approve`, { reviewed: true }));
});

await step('Reabrir, pedir esclarecimento e a família retomar pelo mesmo link', async () => {
  ok(await api('POST', `/api/forms/responses/${S.resp}/reopen`, { message: 'Revise o item 1, por favor.' }));
  ok(await api('POST', `/api/forms/responses/${S.resp}/clarifications`, { block: S.q.q3, question: 'Que horas ela costuma acordar no fim de semana?' }), 201);
  const d = ok(await pub(S.token, 'GET'));
  assert.equal(d.forms[0].status, 'reaberto');
  assert.equal(d.forms[0].reopenMessage, 'Revise o item 1, por favor.');
  const c = d.forms[0].clarifications[0];
  ok(await pub(S.token, 'PATCH', `/forms/${S.pdfV.id}`, { answers: { [S.q.q1]: '5' } }));
  ok(await pub(S.token, 'POST', `/forms/${S.pdfV.id}/clarifications/${c.id}`, { answer: 'Por volta das 9h.' }));
  ok(await pub(S.token, 'POST', `/forms/${S.pdfV.id}/submit`));
  const x = ok(await api('GET', `/api/forms/responses/${S.resp}`));
  assert.equal(x.response.answers[S.q.q1], '5');
  assert.equal(x.response.clarifications[0].answer, 'Por volta das 9h.');
});

await step('Link expirado, revogado e reenviado (link antigo deixa de funcionar; respostas mantidas)', async () => {
  await db(`UPDATE form_requests SET expires_at=now() - interval '1 day' WHERE id=$1`, [S.req.id]);
  assert.equal((await pub(S.token, 'GET')).status, 410);
  const n = ok(await api('POST', `/api/forms/requests/${S.req.id}/resend`, { days: 5 }));
  assert.equal((await pub(S.token, 'GET')).status, 404, 'link antigo continua funcionando');
  const t2 = tokenOf(n.link);
  const d = ok(await pub(t2, 'GET'));
  assert.equal(d.forms[0].answers[S.q.q1], '5');
  ok(await api('POST', `/api/forms/requests/${S.req.id}/revoke`));
  assert.equal((await pub(t2, 'GET')).status, 410);
  assert.equal((await pub('x'.repeat(43), 'GET')).status, 404);
  assert.equal((await pub('abc', 'GET')).status, 404);
});

await step('Fluxo completo com o documento Word: preenchimento dos controles do próprio original e auditoria', async () => {
  const r = ok(await api('POST', `/api/forms/patients/${S.leo.id}/requests`, { versionIds: [S.docxV.id] }), 201);
  const t = tokenOf(r.link);
  ok(await pub(t, 'POST', '/consent', { accepted: true, name: 'Pai do Leo' }));
  const d = ok(await pub(t, 'GET'));
  const bl = d.forms[0].blocks;
  const esc = bl.find((b) => b.text === 'Escova os dentes sozinho');
  const cam = bl.find((b) => b.text === 'Veste a camiseta, com ajuda');
  const obs = bl.filter((b) => b.text === 'Obs.:');
  const nome = bl.find((b) => b.text === 'NOME:');
  const ans = { [esc.id]: esc.options.find((o) => o.label === 'SIM').value, [cam.id]: cam.options.find((o) => o.label === 'NÃO').value, [obs[0].id]: 'Usa escova elétrica', [obs[1].id]: 'Precisa de ajuda com a gola', [nome.id]: 'Leonardo Outro' };
  ok(await pub(t, 'PATCH', `/forms/${S.docxV.id}`, { answers: ans }));
  ok(await pub(t, 'POST', `/forms/${S.docxV.id}/submit`));
  const reqs = ok(await api('GET', `/api/forms/patients/${S.leo.id}/requests`));
  const respId = reqs.find((x) => x.id === r.id).forms[0].response_id;
  const o = ok(await api('POST', `/api/forms/responses/${respId}/outputs`), 201);
  assert.equal(o.audit_status, 'aprovado', JSON.stringify({ c: o.technical.checks, p: o.technical.problems }));
  assert.ok(o.pdf_file_id && o.pdf_file_id !== o.file_id, 'PDF do Word não gerado');
  const file = await api('GET', `/api/forms/outputs/${o.id}/download`, undefined, { raw: true });
  const xml = await (await JSZip.loadAsync(file.buffer)).file('word/document.xml').async('string');
  assert.match(xml, /Usa escova elétrica/);
  assert.match(xml, /Leonardo Outro/);
  assert.equal((xml.match(/w14:checked w14:val="1"/g) || []).length, 2);
  assert.match(xml, /Veste a camiseta, com ajuda/);
  const pdf = await api('GET', `/api/forms/outputs/${o.id}/download?format=pdf`, undefined, { raw: true });
  assert.equal(pdf.buffer.subarray(0, 5).toString(), '%PDF-');
});

await step('Nova versão de documento não afeta formulários já enviados', async () => {
  const nv = ok(await api('POST', `/api/forms/versions/${S.pdfV.id}/revise`), 201);
  assert.equal(nv.version, 2);
  const x = ok(await api('GET', `/api/forms/responses/${S.resp}`));
  assert.equal(x.version.id, S.pdfV.id);
  const avail = ok(await api('GET', '/api/forms/available'));
  assert.ok(avail.some((a) => a.version_id === S.pdfV.id), 'versão aprovada continua disponível até a nova ser aprovada');
  assert.equal((await api('DELETE', `/api/forms/versions/${S.pdfV.id}`)).status, 409);
});

await step('Isolamento: outra profissional não acessa documentos, envios nem respostas', async () => {
  const mine = cookie;
  await db('INSERT INTO users(email, name, password_hash) VALUES ($1,$2,$3)', ['outra.forms@clinica.com', 'Outra TO', await bcrypt.hash('senhaOutra123', 10)]);
  cookie = '';
  ok(await api('POST', '/api/auth/login', { email: 'outra.forms@clinica.com', password: 'senhaOutra123' }));
  assert.equal((await api('GET', `/api/forms/versions/${S.pdfV.id}`)).status, 404);
  assert.equal((await api('GET', `/api/forms/responses/${S.resp}`)).status, 404);
  assert.equal(ok(await api('GET', '/api/forms/library')).length, 0);
  cookie = mine;
});

await step('Privacidade: o nome completo da criança não vai para a IA; painel e backup incluem o módulo', async () => {
  if (process.env.MOCK_LOG) {
    const fs = await import('node:fs');
    const lines = fs.readFileSync(process.env.MOCK_LOG, 'utf8').split('\n').filter((l) => l.includes('"forms.validate"'));
    assert.ok(lines.length > 0);
    assert.ok(lines.every((l) => !l.includes('Beatriz Teste Lima') && !l.includes('Rosa Lima')), 'dado identificável enviado à IA');
  }
  const dash = ok(await api('GET', '/api/forms/dashboard'));
  assert.ok(dash.counts.completed >= 2);
  const b = await api('POST', '/api/system/backup/export', { passphrase: 'frase-do-backup-123' }, { raw: true });
  assert.equal(b.status, 200);
});

console.log(`\n${passed} verificações do módulo de questionários aprovadas.`);
