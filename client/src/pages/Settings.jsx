import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Upload, Trash2, ShieldCheck, Download, Activity, KeyRound, LogOut } from 'lucide-react';
import { get, put, post, del, upload, download, fmtDateTime, fmtDate } from '../api.js';
import { Field, Skeleton, AutoTextarea, Spinner, useAction, useToast, useConfirm } from '../ui.jsx';

const TABS = [['perfil', 'Perfil profissional'], ['documento', 'Documento'], ['ia', 'IA e privacidade'], ['seguranca', 'Segurança'], ['dados', 'Dados e backup'], ['auditoria', 'Registro de atividades']];

export default function Settings() {
  const [s, setS] = useState(null);
  const [tab, setTab] = useState(() => { const h = location.hash.slice(1); return TABS.some(([k]) => k === h) ? h : 'perfil'; });
  const [busy, run] = useAction();
  const toast = useToast();
  useEffect(() => { get('/system/settings').then(setS).catch((e) => toast(e, 'err')); }, []); // eslint-disable-line
  if (!s) return <div className="card"><Skeleton lines={6} /></div>;
  const set = (sec, k, v) => setS({ ...s, [sec]: { ...s[sec], [k]: v } });
  const save = (patch) => run('save', async () => setS(await put('/system/settings', patch)), 'Configurações salvas.');
  return (
    <>
      <div className="page-head"><div><h1>Configurações</h1></div></div>
      <div className="tabs">{TABS.map(([k, l]) => <button key={k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'perfil' && (
        <section className="card stack">
          <p className="ink2">Usado na assinatura e na identificação dos documentos.</p>
          <div className="grid2">
            <Field label="Nome completo"><input className="input" value={s.profile.name} onChange={(e) => set('profile', 'name', e.target.value)} /></Field>
            <Field label="Profissão"><input className="input" value={s.profile.profession} onChange={(e) => set('profile', 'profession', e.target.value)} /></Field>
            <Field label="Conselho" hint="Ex.: CREFITO-3"><input className="input" value={s.profile.council} onChange={(e) => set('profile', 'council', e.target.value)} /></Field>
            <Field label="Número de registro"><input className="input" value={s.profile.councilNumber} onChange={(e) => set('profile', 'councilNumber', e.target.value)} placeholder="Ex.: 12345-TO" /></Field>
            <Field label="Formação complementar" hint="Opcional, aparece abaixo da assinatura."><input className="input" value={s.profile.specialties} onChange={(e) => set('profile', 'specialties', e.target.value)} placeholder="Ex.: Formação em Integração Sensorial" /></Field>
            <Field label="Cidade" hint="Usada na linha de local e data."><input className="input" value={s.profile.city} onChange={(e) => set('profile', 'city', e.target.value)} /></Field>
            <Field label="Clínica / instituição"><input className="input" value={s.profile.clinic} onChange={(e) => set('profile', 'clinic', e.target.value)} /></Field>
            <Field label="Reavaliação padrão (meses)" hint="Para calcular as próximas reavaliações."><input className="input" type="number" min={1} max={36} value={s.reassessmentMonths} onChange={(e) => setS({ ...s, reassessmentMonths: Number(e.target.value) })} /></Field>
          </div>
          <button className="btn primary" style={{ alignSelf: 'flex-start' }} onClick={() => save({ profile: s.profile, reassessmentMonths: s.reassessmentMonths })} disabled={!!busy}>Salvar</button>
        </section>
      )}
      {tab === 'documento' && <DocumentSettings s={s} setS={setS} set={set} save={save} busy={busy} />}
      {tab === 'ia' && <AiSettings s={s} set={set} save={save} busy={busy} />}
      {tab === 'seguranca' && <Security />}
      {tab === 'dados' && <DataSettings s={s} set={set} save={save} />}
      {tab === 'auditoria' && <Audit />}
    </>
  );
}

function ImageSlot({ label, fileId, kind, setS }) {
  const [busy, run] = useAction();
  const [src, setSrc] = useState(null);
  useEffect(() => {
    if (!fileId) { setSrc(null); return; }
    let url;
    fetch(`/api/files/${fileId}?inline=1`, { credentials: 'same-origin' }).then((r) => r.blob()).then((b) => { url = URL.createObjectURL(b); setSrc(url); }).catch(() => {});
    return () => url && URL.revokeObjectURL(url);
  }, [fileId]);
  return (
    <div className="field">
      <span className="label">{label}</span>
      <div className="row">
        <div style={{ width: 180, height: 80, border: '1px dashed var(--line-2)', borderRadius: 8, display: 'grid', placeItems: 'center', background: '#fff', overflow: 'hidden' }}>
          {src ? <img src={src} alt={label} style={{ maxWidth: '100%', maxHeight: '100%' }} /> : <small className="muted">nenhuma</small>}
        </div>
        <label className="btn sm"><Upload size={15} />{busy ? 'Enviando…' : 'Enviar PNG/JPG'}<input type="file" accept="image/png,image/jpeg" className="sr" onChange={(e) => e.target.files?.[0] && run('u', async () => setS(await upload(`/system/settings/${kind}`, e.target.files[0])), 'Imagem salva.')} /></label>
        {fileId && <button className="btn ghost sm" onClick={() => run('d', async () => setS(await del(`/system/settings/${kind}`)))}><Trash2 size={15} />Remover</button>}
      </div>
    </div>
  );
}

function DocumentSettings({ s, setS, set, save, busy }) {
  const d = s.document;
  return (
    <section className="card stack">
      <div className="banner">Com modelos em Word, a exportação usa o cabeçalho, rodapé, logotipo e fontes do próprio arquivo. Estas opções valem para modelos em PDF e para a estrutura padrão. A assinatura vale para todos.</div>
      <div className="grid2">
        <ImageSlot label="Logotipo (cabeçalho)" fileId={d.logoFileId} kind="logo" setS={setS} />
        <ImageSlot label="Imagem da assinatura" fileId={d.signatureFileId} kind="signature" setS={setS} />
        <Field label="Texto do cabeçalho"><AutoTextarea value={d.headerText} onChange={(v) => set('document', 'headerText', v)} minRows={2} placeholder="Nome da clínica, endereço…" /></Field>
        <Field label="Texto do rodapé"><AutoTextarea value={d.footerText} onChange={(v) => set('document', 'footerText', v)} minRows={2} placeholder="Contato, site…" /></Field>
        <Field label="Fonte"><select className="select" value={d.fontFamily} onChange={(e) => set('document', 'fontFamily', e.target.value)}>{['Arial', 'Calibri', 'Times New Roman', 'Cambria', 'Georgia', 'Verdana'].map((f) => <option key={f}>{f}</option>)}</select></Field>
        <div className="grid2">
          <Field label="Tamanho (pt)"><input className="input" type="number" min={8} max={16} step={0.5} value={d.fontSize} onChange={(e) => set('document', 'fontSize', Number(e.target.value))} /></Field>
          <Field label="Entrelinhas"><select className="select" value={d.lineSpacing} onChange={(e) => set('document', 'lineSpacing', Number(e.target.value))}>{[1, 1.15, 1.5, 2].map((v) => <option key={v} value={v}>{v}</option>)}</select></Field>
        </div>
      </div>
      <label className="check"><input type="checkbox" checked={d.includeSignature} onChange={(e) => set('document', 'includeSignature', e.target.checked)} /><span>Incluir bloco de assinatura (nome, profissão e registro)</span></label>
      <label className="check"><input type="checkbox" checked={d.includeDateLine} onChange={(e) => set('document', 'includeDateLine', e.target.checked)} /><span>Incluir linha de local e data</span></label>
      <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={!!busy} onClick={() => { const { logoFileId, signatureFileId, ...rest } = d; save({ document: rest }); }}>Salvar</button>
    </section>
  );
}

function AiSettings({ s, set, save, busy }) {
  const [info, setInfo] = useState(null);
  const [t, run] = useAction();
  const [ping, setPing] = useState(null);
  useEffect(() => { get('/system/ai').then(setInfo).catch(() => {}); }, []);
  const a = s.ai;
  return (
    <div className="stack" style={{ gap: 18 }}>
      <section className="card stack">
        <h2>Privacidade no uso da IA</h2>
        <label className="check"><input type="checkbox" checked={a.enabled} onChange={(e) => set('ai', 'enabled', e.target.checked)} /><span><b>Permitir o uso da IA</b><br /><small>Desativado, todas as funções de IA ficam bloqueadas; formulários, edição e exportação continuam funcionando.</small></span></label>
        <label className="check"><input type="checkbox" checked={a.pseudonymize} onChange={(e) => set('ai', 'pseudonymize', e.target.checked)} /><span><b>Substituir nomes de responsáveis e da escola antes do envio</b><br /><small>O nome da criança é sempre substituído por um marcador e a data de nascimento nunca é enviada (apenas a idade). Os nomes reais são recolocados no texto aqui no servidor.</small></span></label>
        <label className="check"><input type="checkbox" checked={a.requireConsent} onChange={(e) => set('ai', 'requireConsent', e.target.checked)} /><span><b>Exigir consentimento registrado no cadastro</b><br /><small>Bloqueia a IA para crianças sem consentimento do responsável registrado.</small></span></label>
        <Field label="Como se referir à criança nos documentos">
          <select className="select" value={a.childReference} onChange={(e) => set('ai', 'childReference', e.target.value)} style={{ maxWidth: 320 }}>
            <option value="primeiro_nome">Primeiro nome</option><option value="nome_completo">Nome completo</option><option value="iniciais">Iniciais</option><option value="a_crianca">"a criança"</option>
          </select>
        </Field>
        <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={!!busy} onClick={() => save({ ai: a })}>Salvar</button>
      </section>
      <section className="card stack">
        <div className="card-head"><h2>Serviço de IA</h2><button className="btn sm" onClick={() => run('p', async () => setPing(await post('/system/ai/test')))} disabled={!!t}>{t ? <Spinner /> : <Activity size={15} />}Testar conexão</button></div>
        {!info ? <Skeleton /> : (
          <dl className="kv">
            <dt>Situação</dt><dd>{info.configured ? <span className="badge aprovado">configurado</span> : <span className="badge err">sem chave de API no servidor</span>}</dd>
            <dt>Modelo de redação</dt><dd>{info.writerModel}</dd>
            <dt>Modelo ágil (conversa)</dt><dd>{info.fastModel}</dd>
            <dt>Uso nos últimos 30 dias</dt><dd>{info.usage.calls} solicitações · {Number(info.usage.input).toLocaleString('pt-BR')} tokens de entrada · {Number(info.usage.output).toLocaleString('pt-BR')} de saída · {info.usage.errors} falhas</dd>
            {info.lastErrors?.length > 0 && <><dt>Últimas falhas</dt><dd>{info.lastErrors.map((e, i) => <div key={i}><small>{fmtDateTime(e.at)} · {e.task}: {e.error}</small></div>)}</dd></>}
          </dl>
        )}
        {ping && <div className="banner ok">Conexão OK com {ping.model} ({ping.ms} ms).</div>}
        <small className="muted">Os dados enviados à API da Anthropic não são usados para treinar modelos, conforme os termos comerciais da API. O modelo pode ser trocado pelas variáveis AI_MODEL_WRITER e AI_MODEL_FAST do servidor.</small>
      </section>
    </div>
  );
}

function Security() {
  const [f, setF] = useState({ current: '', next: '', confirm: '' });
  const [sessions, setSessions] = useState(null);
  const [busy, run] = useAction();
  const toast = useToast();
  const load = () => get('/auth/sessions').then(setSessions).catch(() => {});
  useEffect(() => { load(); }, []);
  return (
    <div className="grid2" style={{ alignItems: 'start' }}>
      <section className="card stack">
        <h2 className="row"><KeyRound size={19} />Alterar senha</h2>
        <Field label="Senha atual"><input className="input" type="password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} autoComplete="current-password" /></Field>
        <Field label="Nova senha" hint="Mínimo de 10 caracteres. Não use sequências (1234567890), repetições, seu nome ou e-mail. Uma frase longa é forte e fácil de lembrar."><input className="input" type="password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} autoComplete="new-password" /></Field>
        <Field label="Confirme a nova senha"><input className="input" type="password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} autoComplete="new-password" /></Field>
        <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={!!busy || !f.current || f.next.length < 10} onClick={() => {
          if (f.next !== f.confirm) return toast('As senhas não conferem.', 'err');
          run('pw', async () => { await post('/auth/password', { current: f.current, next: f.next }); setF({ current: '', next: '', confirm: '' }); load(); window.dispatchEvent(new Event('to:auth-refresh')); }, 'Senha alterada. As demais sessões foram encerradas.');
        }}>Alterar senha</button>
      </section>
      <section className="card stack">
        <div className="card-head"><h2>Sessões ativas</h2><button className="btn sm" onClick={() => run('rv', async () => { await post('/auth/sessions/revoke-others'); load(); }, 'Outras sessões encerradas.')}><LogOut size={15} />Encerrar as outras</button></div>
        {!sessions ? <Skeleton /> : sessions.map((x) => (
          <div key={x.id} className="list-item"><div className="grow"><div className="title">{x.current ? 'Esta sessão' : (x.user_agent || 'Navegador').slice(0, 60)}</div><small>Início {fmtDateTime(x.created_at)} · última atividade {fmtDateTime(x.last_seen_at)} · IP {x.ip}</small></div>{x.current && <span className="badge aprovado">atual</span>}</div>
        ))}
        <small className="muted">Sessões expiram após inatividade e têm duração máxima definida no servidor.</small>
      </section>
      <RecoveryCodes />
    </div>
  );
}

function RecoveryCodes() {
  const [st, setSt] = useState(null);
  const [pw, setPw] = useState('');
  const [codes, setCodes] = useState(null);
  const [busy, run] = useAction();
  const toast = useToast();
  const load = () => get('/auth/recovery-codes').then(setSt).catch(() => {});
  useEffect(() => { load(); }, []);
  const txt = codes ? `Códigos de recuperação — Relatórios TO\nGerados em ${new Date().toLocaleString('pt-BR')}\nCada código vale uma única vez. Guarde em local seguro.\n\n${codes.join('\n')}\n` : '';
  return (
    <section className="card stack">
      <h2 className="row"><KeyRound size={19} />Códigos de recuperação</h2>
      <p className="ink2" style={{ margin: 0 }}>Permitem redefinir a senha pela tela de login (“Esqueci minha senha”) caso você a esqueça. Gere, imprima ou guarde num gerenciador de senhas.</p>
      {st && <div className={`banner ${st.active ? 'ok' : 'warn'}`}>{st.active ? `${st.active} código(s) disponível(is) — gerados em ${fmtDateTime(st.created_at)}.` : 'Nenhum código gerado ainda: se esquecer a senha, só quem administra o servidor poderá redefini-la.'}</div>}
      {codes ? (
        <div className="stack tight">
          <div className="banner warn">Estes códigos aparecem só agora. Gerar novos invalida os anteriores.</div>
          <pre style={{ margin: 0, padding: 12, background: 'var(--panel-2)', borderRadius: 10, fontSize: 15, columns: 2 }}>{codes.join('\n')}</pre>
          <div className="row">
            <button className="btn sm" onClick={async () => { try { await navigator.clipboard.writeText(txt); toast('Códigos copiados.'); } catch { toast('Não foi possível copiar.', 'err'); } }}>Copiar</button>
            <button className="btn sm" onClick={() => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/plain' })); a.download = 'codigos-de-recuperacao.txt'; a.click(); URL.revokeObjectURL(a.href); }}>Baixar .txt</button>
            <button className="btn sm ghost" onClick={() => { setCodes(null); load(); }}>Pronto, guardei</button>
          </div>
        </div>
      ) : (
        <div className="row">
          <input className="input" style={{ maxWidth: 240 }} type="password" placeholder="Senha atual" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
          <button className="btn" disabled={!pw || !!busy} onClick={() => run('rc', async () => { const r = await post('/auth/recovery-codes', { current: pw }); setPw(''); setCodes(r.codes); })}>{st?.active ? 'Gerar novos códigos' : 'Gerar códigos'}</button>
        </div>
      )}
    </section>
  );
}

function DataSettings({ s, set, save }) {
  const [pass, setPass] = useState('');
  const [imp, setImp] = useState({ file: null, pass: '' });
  const [ret, setRet] = useState(null);
  const [busy, run] = useAction();
  useEffect(() => { get('/system/retention').then(setRet).catch(() => {}); }, []);
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="grid2" style={{ alignItems: 'start' }}>
        <section className="card stack">
          <h2 className="row"><Download size={19} />Exportar backup criptografado</h2>
          <p className="ink2">Um arquivo com todos os seus dados (crianças, relatórios, versões, atendimentos, objetivos, modelos e documentos), protegido por uma senha que só você conhece. Guarde a senha: sem ela o backup não pode ser aberto.</p>
          <Field label="Senha do backup" hint="Mínimo de 10 caracteres. Não use sequências (1234567890), repetições, seu nome ou e-mail. Uma frase longa é forte e fácil de lembrar."><input className="input" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" /></Field>
          <button className="btn primary" style={{ alignSelf: 'flex-start' }} disabled={pass.length < 10 || !!busy} onClick={() => run('exp', () => download('/system/backup/export', { method: 'POST', body: { passphrase: pass } }), 'Backup gerado.')}>{busy === 'exp' ? <Spinner /> : <Download size={17} />}Gerar backup</button>
        </section>
        <section className="card stack">
          <h2 className="row"><Upload size={19} />Restaurar backup</h2>
          <p className="ink2">Importa um backup desta plataforma. Registros que já existem não são sobrescritos.</p>
          <input className="input" type="file" accept=".tobackup" onChange={(e) => setImp({ ...imp, file: e.target.files?.[0] || null })} />
          <Field label="Senha do backup"><input className="input" type="password" value={imp.pass} onChange={(e) => setImp({ ...imp, pass: e.target.value })} /></Field>
          <button className="btn" style={{ alignSelf: 'flex-start' }} disabled={!imp.file || !imp.pass || !!busy} onClick={() => run('imp', async () => { const r = await upload('/system/backup/import', imp.file, { passphrase: imp.pass }); return r; }, 'Backup importado.')}>{busy === 'imp' ? <Spinner /> : <Upload size={17} />}Importar</button>
        </section>
      </div>
      <section className="card stack">
        <h2 className="row"><ShieldCheck size={19} />Retenção de prontuários</h2>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="Prazo de guarda após o arquivamento (anos)" hint="Confirme o prazo exigido pelo seu conselho profissional e pela legislação aplicável."><input className="input" type="number" min={1} max={50} value={s.retention.years} onChange={(e) => set('retention', 'years', Number(e.target.value))} style={{ maxWidth: 140 }} /></Field>
          <button className="btn" onClick={() => save({ retention: s.retention }).then(() => get('/system/retention').then(setRet))}>Salvar prazo</button>
        </div>
        {ret && (ret.eligible.length ? (
          <div className="stack tight"><b>Prontuários arquivados há mais de {ret.years} anos (elegíveis para exclusão):</b>
            {ret.eligible.map((p) => <Link key={p.id} to={`/pacientes/${p.id}`} className="list-item"><span className="grow">{p.name}</span><small>arquivado em {fmtDate(p.archived_at)}</small></Link>)}
          </div>
        ) : <p className="muted">Nenhum prontuário arquivado ultrapassou o prazo de guarda.</p>)}
      </section>
    </div>
  );
}

const ACTIONS = {
  'auth.login': 'Entrada no sistema', 'auth.logout': 'Saída', 'auth.login_failed': 'Tentativa de acesso recusada', 'auth.setup': 'Configuração inicial', 'auth.password_changed': 'Senha alterada', 'auth.sessions_revoked': 'Sessões encerradas', 'auth.recovery_codes': 'Códigos de recuperação gerados', 'auth.password_recovered': 'Senha redefinida com código de recuperação', 'auth.recover_failed': 'Tentativa de recuperação recusada', 'auth.password_reset_admin': 'Senha redefinida pelo administrador',
  'patient.create': 'Criança cadastrada', 'patient.update': 'Cadastro alterado', 'patient.archive': 'Prontuário arquivado', 'patient.unarchive': 'Prontuário reativado', 'patient.delete_permanent': 'Prontuário excluído definitivamente', 'patient.file_upload': 'Documento anexado', 'patient.file_delete': 'Documento excluído',
  'report.create': 'Relatório criado', 'report.generate': 'Relatório gerado', 'report.review': 'Revisão executada', 'report.approve': 'Relatório aprovado', 'report.reopen': 'Relatório reaberto', 'report.export': 'Relatório exportado', 'report.delete': 'Relatório excluído', 'report.analyze': 'Análise clínica executada', 'report.version_saved': 'Versão salva', 'report.version_restored': 'Versão restaurada', 'report.meta_update': 'Detalhes do relatório alterados',
  'template.create': 'Modelo enviado', 'template.update': 'Modelo alterado', 'template.delete': 'Modelo excluído', 'template.reprocess': 'Modelo reanalisado',
  'attendance.create': 'Atendimento registrado', 'attendance.update': 'Atendimento alterado', 'attendance.delete': 'Atendimento excluído', 'goal.create': 'Objetivo criado', 'goal.update': 'Objetivo alterado', 'goal.delete': 'Objetivo excluído', 'goal.suggest': 'Objetivos sugeridos pela IA', 'comparison.create': 'Comparação realizada',
  'backup.export': 'Backup exportado', 'backup.import': 'Backup importado', 'settings.update': 'Configurações alteradas', 'file.download': 'Arquivo baixado',
};

function Audit() {
  const [list, setList] = useState(null);
  useEffect(() => { get('/system/audit').then(setList).catch(() => setList([])); }, []);
  if (!list) return <div className="card"><Skeleton /></div>;
  return (
    <section className="card">
      <p className="ink2" style={{ marginBottom: 10 }}>Registro das últimas 300 ações da sua conta. Não contém conteúdo clínico.</p>
      <div className="scroll"><table className="tbl"><thead><tr><th>Data</th><th>Ação</th><th>Detalhe</th><th className="hide-mobile">IP</th></tr></thead>
        <tbody>{list.map((a, i) => <tr key={i}><td className="nowrap">{fmtDateTime(a.at)}</td><td>{ACTIONS[a.action] || a.action}</td><td><small>{a.meta?.format ? a.meta.format.toUpperCase() : a.meta?.kind || ''}</small></td><td className="hide-mobile"><small>{a.ip}</small></td></tr>)}</tbody></table></div>
    </section>
  );
}
