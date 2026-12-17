// Questionários para os responsáveis: painel de acompanhamento e Biblioteca de Avaliações e Documentos.
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ClipboardList, Upload, FileText, CheckCircle2, AlertTriangle, Loader2, Archive, ArchiveRestore, RefreshCw, Library, LayoutDashboard } from 'lucide-react';
import { get, patch, upload, fmtDateTime } from '../api.js';
import { Modal, Field, Empty, Skeleton, useToast } from '../ui.jsx';

export const REQ_STATUS = { enviado: 'Enviado — não iniciado', em_andamento: 'Em andamento', concluido: 'Concluído', revogado: 'Link desativado' };
export const RESP_STATUS = { nao_iniciado: 'Não iniciado', em_andamento: 'Em andamento', concluido: 'Concluído', reaberto: 'Reaberto para revisão' };
const VCLASS = { aprovado: 'aprovado', conferencia: 'em_revisao', processando: 'pri', erro: 'err', substituido: '' };

export default function Forms() {
  const [tab, setTab] = useState(() => (location.hash === '#biblioteca' ? 'biblioteca' : 'painel'));
  useEffect(() => { history.replaceState(null, '', `#${tab}`); }, [tab]);
  return (
    <>
      <div className="page-head">
        <div><h1>Questionários para os responsáveis</h1><p>Documentos conferidos, links individuais, acompanhamento das respostas e documentos originais preenchidos e auditados.</p></div>
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" className={`tab ${tab === 'painel' ? 'on' : ''}`} aria-selected={tab === 'painel'} onClick={() => setTab('painel')}><LayoutDashboard size={17} />Acompanhamento</button>
        <button role="tab" className={`tab ${tab === 'biblioteca' ? 'on' : ''}`} aria-selected={tab === 'biblioteca'} onClick={() => setTab('biblioteca')}><Library size={17} />Biblioteca de Avaliações e Documentos</button>
      </div>
      {tab === 'painel' ? <Panel goLibrary={() => setTab('biblioteca')} /> : <LibraryView />}
    </>
  );
}

function Panel({ goLibrary }) {
  const [d, setD] = useState(null);
  useEffect(() => { get('/forms/dashboard').then(setD).catch(() => setD({ counts: {}, recent: [] })); }, []);
  if (!d) return <div className="card"><Skeleton lines={5} /></div>;
  const c = d.counts;
  const stats = [
    ['Crianças cadastradas', c.patients], ['Questionários enviados', c.forms], ['Não iniciados', c.notStarted], ['Em andamento', c.inProgress], ['Concluídos', c.completed],
    ['Pendências', c.pending, c.pending ? 'warn' : ''], ['Documentos aguardando conferência', c.docsToConfer, c.docsToConfer ? 'warn' : '', goLibrary], ['Preenchidos aguardando sua aprovação', c.outputsAwaitingApproval],
  ];
  return (
    <div className="stack">
      <div className="grid4">
        {stats.map(([l, n, cls, fn]) => <button key={l} className={`card stat ${cls || ''}`} style={{ textAlign: 'left', cursor: fn ? 'pointer' : 'default' }} onClick={fn}><b>{n ?? 0}</b><span>{l}</span></button>)}
      </div>
      <section className="card">
        <div className="card-head"><h2>Envios recentes</h2><small className="muted">Para enviar: abra a criança › aba “Questionários”.</small></div>
        {!d.recent.length ? <Empty icon={ClipboardList} title="Nenhum questionário enviado ainda">Primeiro adicione e confira os documentos na Biblioteca; depois selecione, no cadastro da criança, quais avaliações enviar aos responsáveis.</Empty> : (
          <div className="list">
            {d.recent.map((r) => (
              <div key={r.id} className="list-item" style={{ alignItems: 'flex-start' }}>
                <div className="grow">
                  <div className="title"><Link to={`/pacientes/${r.patient_id}#questionarios`}>{r.patient_name || 'Criança'}</Link> <span className={`badge ${r.status === 'concluido' ? 'aprovado' : r.status === 'revogado' || r.expired ? 'err' : 'em_revisao'}`}>{r.expired && r.status !== 'concluido' ? 'Link expirado' : REQ_STATUS[r.status]}</span></div>
                  <small className="muted">Enviado em {fmtDateTime(r.created_at)}{r.last_activity_at ? ` · última atividade ${fmtDateTime(r.last_activity_at)}` : ' · ainda não acessado'}</small>
                  <div className="stack tight" style={{ marginTop: 6 }}>
                    {r.forms.map((f) => (
                      <div key={f.response_id} className="row" style={{ fontSize: 14 }}>
                        <Link to={`/questionarios/respostas/${f.response_id}`}>{f.code} · {f.name}</Link>
                        <span className="muted">{f.answered}/{f.questions} · {RESP_STATUS[f.status]}</span>
                        {f.output && <span className={`badge aud-${f.output.audit_status}`}>{f.output.statusLabel}{f.output.approved_at ? ' · aprovado por você' : ''}</span>}
                        {f.issues > 0 && <span className="badge rascunho">{f.issues} ponto(s) de atenção</span>}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function LibraryView() {
  const [list, setList] = useState(null);
  const [add, setAdd] = useState(null);
  const toast = useToast();
  const load = () => get('/forms/library').then(setList).catch((e) => toast(e, 'err'));
  useEffect(() => { load(); }, []); // eslint-disable-line
  useEffect(() => {
    if (!list?.some((t) => t.versions.some((v) => v.status === 'processando'))) return undefined;
    const t = setTimeout(load, 4000);
    return () => clearTimeout(t);
  }, [list]); // eslint-disable-line
  if (!list) return <div className="card"><Skeleton lines={5} /></div>;
  const archive = async (t) => { try { await patch(`/forms/library/${t.id}`, { status: t.status === 'ativo' ? 'arquivado' : 'ativo' }); load(); } catch (e) { toast(e, 'err'); } };
  return (
    <div className="stack">
      <div className="banner"><FileText size={18} /><span>Envie os documentos <b>preenchíveis</b> (PDF com campos ou Word com campos de formulário). A IA lê todas as perguntas, instruções, alternativas e campos, <b>sem alterar uma vírgula</b>, e liga cada pergunta ao campo do documento. Nada fica disponível para os responsáveis antes da sua conferência página a página.</span></div>
      <div className="row between"><h2 style={{ margin: 0 }}>{list.length} documento(s)</h2><button className="btn primary" onClick={() => setAdd({})}><Upload size={17} />Adicionar documento</button></div>
      {!list.length && <div className="card"><Empty icon={Library} title="Biblioteca vazia">Adicione os questionários e escalas que você usa com as famílias.</Empty></div>}
      {list.map((t) => {
        const last = t.versions[0];
        return (
          <section key={t.id} className="card stack tight" style={t.status === 'arquivado' ? { opacity: 0.65 } : null}>
            <div className="card-head" style={{ marginBottom: 0 }}>
              <div><h2 style={{ margin: 0 }}>{t.name}</h2><small className="muted">{t.code} · {t.current ? `versão ${t.current.version} aprovada · ${t.current.forGuardians} perguntas para os responsáveis` : 'sem versão aprovada'}{t.status === 'arquivado' ? ' · arquivado' : ''}</small></div>
              <div className="row">
                <button className="btn sm ghost" onClick={() => setAdd({ template: t })}><RefreshCw size={15} />Enviar nova versão</button>
                <button className="btn sm ghost" onClick={() => archive(t)}>{t.status === 'ativo' ? <><Archive size={15} />Arquivar</> : <><ArchiveRestore size={15} />Reativar</>}</button>
              </div>
            </div>
            {t.description && <p className="ink2" style={{ margin: 0 }}>{t.description}</p>}
            <div className="list">
              {t.versions.map((v) => (
                <Link key={v.id} to={`/questionarios/documentos/${v.id}`} className="list-item">
                  <div className="grow">
                    <div className="title">Versão {v.version} <span className={`badge ${VCLASS[v.status]}`}>{v.status === 'processando' && <Loader2 size={12} className="spin-icon" style={{ animation: 'spin .8s linear infinite' }} />}{v.statusLabel}</span></div>
                    <small className="muted">
                      {v.status === 'processando' ? (v.processing?.step ? `Processando: ${v.processing.step}…` : 'Na fila de processamento…')
                        : v.status === 'erro' ? v.processing?.error
                          : `${v.pageCount} página(s)/parte(s) · ${v.questions} perguntas · ${v.fieldsMapped}/${v.fieldsTotal} campos ligados · ${v.pagesConfirmed}/${v.pageCount} conferidas${v.errors ? ` · ${v.errors} problema(s)` : ''}${v.uses ? ` · usada em ${v.uses} envio(s)` : ''}`}
                    </small>
                  </div>
                  {v.status === 'aprovado' ? <CheckCircle2 size={20} color="var(--ok)" /> : v.status === 'conferencia' || v.status === 'erro' ? <AlertTriangle size={20} color="var(--warn)" /> : null}
                </Link>
              ))}
            </div>
            {last?.status === 'conferencia' && <Link className="btn sm primary" style={{ alignSelf: 'flex-start' }} to={`/questionarios/documentos/${last.id}`}>Conferir extração</Link>}
          </section>
        );
      })}
      {add && <AddDoc ctx={add} onClose={() => setAdd(null)} onDone={() => { setAdd(null); load(); }} />}
    </div>
  );
}

function AddDoc({ ctx, onClose, onDone }) {
  const [file, setFile] = useState(null);
  const [name, setName] = useState(ctx.template?.name || '');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const nav = useNavigate();
  const send = async () => {
    setBusy(true);
    try {
      const r = await upload('/forms/library', file, { name: name || undefined, description, template_id: ctx.template?.id });
      toast('Documento recebido. A leitura começou — você pode acompanhar aqui.');
      onDone();
      nav(`/questionarios/documentos/${r.version_id}`);
    } catch (e) { toast(e, 'err'); setBusy(false); }
  };
  return (
    <Modal title={ctx.template ? `Nova versão — ${ctx.template.name}` : 'Adicionar documento à biblioteca'} onClose={onClose} footer={<>
      <button className="btn ghost" onClick={onClose}>Cancelar</button>
      <button className="btn primary" disabled={!file || busy} onClick={send}>{busy ? 'Enviando…' : 'Enviar e processar'}</button>
    </>}>
      <div className="stack">
        <Field label="Arquivo (PDF preenchível ou Word .docx)"><input type="file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" onChange={(e) => setFile(e.target.files?.[0] || null)} /></Field>
        {!ctx.template && <Field label="Nome do documento" hint="Se deixar em branco, usamos o nome do arquivo."><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>}
        {!ctx.template && <Field label="Descrição (opcional)"><textarea className="textarea" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>}
        <p className="muted" style={{ margin: 0, fontSize: 14 }}>O arquivo original fica guardado exatamente como enviado. Se ele já tiver respostas de outra criança, usamos uma cópia com os campos limpos — o original não é alterado.</p>
        {ctx.template && <p className="muted" style={{ margin: 0, fontSize: 14 }}>Formulários já enviados continuam usando a versão com que foram enviados.</p>}
      </div>
    </Modal>
  );
}
