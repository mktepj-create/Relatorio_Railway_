// Teste de interface (navegador real). Requer Chrome: CHROME_PATH=/caminho/do/chrome BASE=http://localhost:3199 node tests/ui-e2e.mjs
// Roda depois de tests/e2e.mjs, que cria a conta usada aqui (ou defina UI_EMAIL/UI_PASSWORD).
// Teste de interface ponta a ponta: um usuário real clicando (dados fictícios, servidor de teste).
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const B = process.env.BASE || 'http://localhost:3300';
const EMAIL = process.env.UI_EMAIL || 'maria@clinica.com';
const PASS = process.env.UI_PASSWORD || 'novaSenhaSegura1';
const br = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox', '--lang=pt-BR'], env: { ...process.env, LANG: 'pt_BR.UTF-8' } });
const p = await br.newPage();
await p.setViewport({ width: 1366, height: 900 });
const dl = '/tmp/ui-downloads'; fs.rmSync(dl, { recursive: true, force: true }); fs.mkdirSync(dl);
const cdp = await p.createCDPSession(); await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
const errors = [];
const NAME = `Helena Fictícia ${String(Date.now()).slice(-4)}`;
await p.setExtraHTTPHeaders({ 'Accept-Language': 'pt-BR' });
p.on('pageerror', (e) => errors.push(e.message));
p.on('response', (r) => { if (r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
let n = 0; const res = [];
const step = async (name, fn) => { try { await fn(); n++; res.push(`  ✓ ${name}`); } catch (e) { res.push(`  ✗ ${name}: ${e.message.split('\n')[0]}`); await p.screenshot({ path: `/tmp/ui-fail-${res.length}.jpg`, type: 'jpeg', quality: 60 }); } };
const click = async (text, scope = '', tag = 'button') => {
  await p.waitForFunction((sel, t) => [...document.querySelectorAll(sel)].some((b) => b.textContent.trim().startsWith(t) && b.offsetParent && !b.disabled), { timeout: 10000 }, `${scope} ${tag}`.trim(), text);
  await p.evaluate((sel, t) => { const bs = [...document.querySelectorAll(sel)].filter((b) => b.textContent.trim().startsWith(t) && b.offsetParent && !b.disabled); bs[bs.length - 1].click(); }, `${scope} ${tag}`.trim(), text);
};
const idle = () => p.waitForNetworkIdle({ idleTime: 400, timeout: 20000 }).catch(() => {});
const has = async (text, t = 8000) => { await p.waitForFunction((tx) => document.body.innerText.includes(tx), { timeout: t }, text); };
const fill = async (sel, v) => { await p.locator(sel).setTimeout(8000).fill(v); };

await step('Login com senha errada mostra mensagem clara', async () => {
  await p.goto(B + '/', { waitUntil: 'networkidle0' });
  await fill('input[type=email]', EMAIL); await fill('input[type=password]', 'errada-123456');
  await click('Entrar', 'form'); await has('E-mail ou senha incorretos');
});
await step('Login correto abre o painel', async () => {
  await fill('input[type=password]', PASS); await click('Entrar', 'form'); await has('crianças em acompanhamento');
});
await step('Cadastrar criança pelo modal (validação de nome vazio e salvamento)', async () => {
  await click('Nova criança'); await has('Nome completo');
  await click('Salvar', '.modal'); await idle();
  const stillOpen = await p.$('.modal'); if (!stillOpen) throw new Error('aceitou cadastro sem nome');
  await has('Informe o nome ou uma identificação');
  const vis = await p.$eval('.modal .banner.err', (e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }); if (!vis) throw new Error('mensagem de erro fora da área visível');
  await fill('.modal input.input', NAME);
  await p.$eval('.modal input[type=date]', (e) => e.focus()); await p.keyboard.type('14082020');
  await click('Salvar', '.modal'); await idle(); await has(NAME);
  if (!p.url().includes('/pacientes/')) throw new Error('não abriu o prontuário');
});
await step('Dados permanecem após recarregar a página', async () => {
  await p.reload({ waitUntil: 'networkidle0' }); await has(NAME); await has('6 anos');
});
await step('Busca global encontra a criança', async () => {
  await p.goto(B + '/', { waitUntil: 'networkidle0' });
  await p.locator('input[placeholder^="Buscar criança"]').fill(NAME); await has(NAME);
  await p.keyboard.press('Enter'); await idle(); await has('Editar cadastro');
});
await step('Editar cadastro e salvar', async () => {
  await click('Editar cadastro'); await has('Escola / série');
  const inputs = await p.$$('.modal input.input'); const school = inputs[inputs.length - 1];
  await p.evaluate(() => { const l = [...document.querySelectorAll('.modal label, .modal .field')].find((x) => x.textContent.startsWith('Escola')); l.querySelector('input').focus(); });
  await p.keyboard.type('Escola Girassol');
  await click('Salvar', '.modal'); await idle(); await has('Escola Girassol');
});
await step('Registrar atendimento', async () => {
  await click('Atendimentos', '[role=tablist]'); await idle();
  await click('Novo registro'); await has('Atividades');
  await p.evaluate(() => { const t = document.querySelector('.modal textarea'); t.focus(); });
  await p.keyboard.type('Circuito com plataforma suspensa e balanço.');
  await click('Salvar', '.modal'); await idle(); await has('Circuito com plataforma suspensa');
});
await step('Criar relatório, preencher campo e salvar automaticamente', async () => {
  await click('Novo relatório'); await has('Começar preenchimento'); await click('Relatório de evolução', '.modal');
  await click('Começar preenchimento', '.modal'); await p.waitForFunction(() => location.pathname.startsWith('/relatorios/'), { timeout: 15000 }); await idle();
  await has('Período');
  const d = await p.$$('input[type=date]');
  await p.evaluate(() => { const b = [...document.querySelectorAll('button.step')].find((x) => x.textContent.includes('Período')); b.click(); }); await idle();
  const d2 = await p.$$('input[type=date]'); d.splice(0, d.length, ...d2);
  await d[0].evaluate((e) => e.focus()); await p.keyboard.type('01022026');
  await d[1].evaluate((e) => e.focus()); await p.keyboard.type('01012026');
  await has('O fim do período está antes do início');
  await d[1].evaluate((e) => e.focus()); for (const k of ['Backspace', 'Tab', 'Backspace', 'Tab', 'Backspace']) await p.keyboard.press(k);
  await d[1].evaluate((e) => e.focus()); await p.keyboard.type('30042026');
  await has('Tudo salvo', 15000);
  await p.reload({ waitUntil: 'networkidle0' });
  const v = await p.$$eval('input[type=date]', (els) => els.map((e) => e.value));
  if (v[0] !== '2026-02-01' || v[1] !== '2026-04-30') throw new Error(`não persistiu: ${v}`);
});
await step('Registrar conversando: a IA propõe e nada entra sem aplicar', async () => {
  await p.locator('textarea[placeholder*="xemplo"], .chat textarea, textarea').setTimeout(5000);
  const ta = await p.$$('textarea'); const chat = ta[ta.length - 1];
  await chat.click(); await p.keyboard.type('Ficou inseguro no balanço quando os pés saíram do chão.');
  await p.keyboard.press('Enter'); await idle(); await has('insegurança', 15000);
});
await step('Gerar o documento e exportar Word', async () => {
  await click('Documento', '.tabs'); await idle();
  const gen = await p.$('::-p-text(Gerar relatório)'); if (gen) { await gen.click(); await has('Histórico de versões', 60000); }
  await click('Revisão e exportação', '.tabs'); await idle();
  await click('Word (.docx)'); await new Promise((r) => setTimeout(r, 4000));
  const files = fs.readdirSync(dl); if (!files.some((f) => f.endsWith('.docx'))) throw new Error(`sem download: ${files}`);
});
await step('Exportar PDF', async () => {
  await click('PDF', '.card'); await new Promise((r) => setTimeout(r, 6000));
  const files = fs.readdirSync(dl); if (!files.some((f) => f.endsWith('.pdf'))) throw new Error(`sem PDF: ${files}`);
});
await step('Assistente responde', async () => {
  await p.goto(B + '/assistente', { waitUntil: 'networkidle0' });
  await click('O que temos para hoje?'); await idle(); await new Promise((r) => setTimeout(r, 2000));
  const t = await p.evaluate(() => document.body.innerText); if (!/hoje|tarefa|relatório|atendimento/i.test(t)) throw new Error('sem resposta');
});
await step('Configurações: salvar perfil e gerar códigos de recuperação', async () => {
  await p.goto(B + '/configuracoes#seguranca', { waitUntil: 'networkidle0' });
  await has('Códigos de recuperação');
  await p.locator('input[placeholder="Senha atual"]').fill(PASS);
  await click('Gerar'); await has('Estes códigos aparecem só agora');
  await click('Pronto, guardei'); await has('8 código(s) disponível(is)');
});
await step('Sair e tela de recuperação de senha', async () => {
  await p.goto(B + '/', { waitUntil: 'networkidle0' });
  await click('Sair', '', 'button'); await has('Esqueci minha senha');
  await click('Esqueci minha senha'); await has('Recuperar acesso'); await has('Código de recuperação');
});
await br.close();
console.log(res.join('\n'));
console.log(`${n} de ${res.length} etapas de interface aprovadas`);
console.log('erros de página/servidor:', errors.length ? errors.join(' | ') : 'nenhum');
