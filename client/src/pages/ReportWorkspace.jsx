import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useNavigate, useLocation } from 'react-router-dom';
import { ClipboardList, Brain, FileText, ShieldCheck, ArrowLeft, FileUp, FolderOpen, PenLine, HelpCircle, MessageSquareText, Cloud, CloudOff, Loader2, Settings2, Lock, AlertTriangle, Trash2 } from 'lucide-react';
import { get, patch, put, del, local, fmtDate, fmtDateTime, download } from '../api.js';
import { kindLabel, STATUS_LABELS, stepProgress, STEP_ORDER, STEPS } from '@shared/schema.js';
import { Modal, Field, Skeleton, useToast, useDebounced, useConfirm, Spinner } from '../ui.jsx';
import AssessmentForm from '../components/AssessmentForm.jsx';
import ChatPanel from '../components/ChatPanel.jsx';
import AnalysisPanel from '../components/AnalysisPanel.jsx';
import DocumentEditor from '../components/DocumentEditor.jsx';
import ReviewPanel from '../components/ReviewPanel.jsx';
import SourcesPanel from '../components/SourcesPanel.jsx';

export default function ReportWorkspace() {
  const { id } = useParams();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [rep, setRep] = useState(null);
  const [values, setValues] = useState({});
  const [stage, setStage] = useState('form');
  const [step, setStep] = useState(0);
  const [chat, setChat] = useState(false);
  const [save, setSave] = useState('saved');
  const [docSave, setDocSave] = useState('saved');
  const [focusSection, setFocusSection] = useState(null);
  const [meta, setMeta] = useState(false);
  const [err, setErr] = useState(null);
  const pending = useRef({});
  const draftKey = `to-form-${id}`;
  const [recover, setRecover] = useState(null);
  const firstLoad = useRef(false);

  const load = useCallback(() => get(`/reports/${id}`).then((r) => {
    setRep(r); setValues(r.values || {});
    if (r.content?.sections?.length) setStage((s) => (s === 'form' && r.status !== 'rascunho' ? 'review' : s));
    else if (r.consolidated && !firstLoad.current) setStage('sources');
    firstLoad.current = true;
    const d = local.get(draftKey);
    if (d?.patch && Object.keys(d.patch).length && r.status !== 'aprovado') setRecover(d);
  }).catch((e) => setErr(e)), [id]); // eslint-disable-line
  useEffect(() => { load(); }, [load]);
  // Pedidos da assistente: abrir numa etapa, iniciar a geração, atualizar após registrar dados.
  const routeLoc = useLocation();
  const [autoGen, setAutoGen] = useState(null);
  useEffect(() => {
    const st = routeLoc.state;
    if (st?.stage) setStage(st.stage);
    if (st?.autoGenerate) setAutoGen({ t: st.autoGenerate, instruction: st.instruction || '' });
  }, [routeLoc.key]); // eslint-disable-line
  useEffect(() => { const h = (e) => { if (e.detail === 'report') load(); }; window.addEventListener('to:refresh', h); return () => window.removeEventListener('to:refresh', h); }, [load]);

  const progressPct = useMemo(() => {
    if (!rep) return 0;
    const ps = rep.steps.map((s) => stepProgress(s, values));
    const t = ps.reduce((a, p) => a + p.total, 0), d = ps.reduce((a, p) => a + p.done, 0);
    return t ? Math.round((d / t) * 100) : 0;
  }, [rep, values]);

  const flush = useCallback(async () => {
    const set = pending.current;
    if (!Object.keys(set).length) return;
    pending.current = {};
    setSave('saving');
    try {
      const r = await patch(`/reports/${id}/values`, { set, progress: progressPct });
      setRep((x) => ({ ...x, missing: r.missing, updated_at: r.updated_at, values_updated_at: new Date().toISOString() }));
      if (!Object.keys(pending.current).length) { local.del(draftKey); setSave('saved'); }
    } catch (e) {
      pending.current = { ...set, ...pending.current };
      setSave('error');
      toast(e.status === 409 ? e.message : `Não foi possível salvar: ${e.message} Nova tentativa em instantes.`, 'err');
      if (e.status !== 409) setTimeout(() => flushRef.current(), 6000);
    }
  }, [id, progressPct]); // eslint-disable-line
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const [saveSoon] = useDebounced(() => flushRef.current(), 900);

  const update = useCallback((p) => {
    setValues((v) => ({ ...v, ...p }));
    Object.assign(pending.current, p);
    local.set(draftKey, { patch: pending.current, at: Date.now() });
    setSave('pending');
    saveSoon();
  }, [saveSoon]); // eslint-disable-line

  useEffect(() => {
    const h = (e) => { if (Object.keys(pending.current).length) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', h);
    return () => { window.removeEventListener('beforeunload', h); flushRef.current(); };
  }, []);

  const onValues = (serverValues, missing) => {
    setValues({ ...serverValues, ...pending.current });
    if (missing) setRep((x) => ({ ...x, missing, values: serverValues, values_updated_at: new Date().toISOString() }));
  };

  if (err) return <div className="card stack"><h2>Não foi possível abrir o relatório</h2><p className="ink2">{err.message}</p><Link to="/relatorios" className="btn">Voltar aos relatórios</Link></div>;
  if (!rep) return <div className="card"><Skeleton lines={6} /></div>;

  const locked = rep.status === 'aprovado';
  const patientName = rep.patient.name || rep.patient.identifier;
  const stages = rep.consolidated ? [
    ['sources', 'Documentos', FolderOpen, `${rep.sources?.length || 0}`],
    ['form', 'Complementação', PenLine, null],
  ] : [
    ['form', 'Preenchimento', ClipboardList, `${progressPct}%`],
    ['analysis', 'Análise clínica', Brain, rep.analysis ? '✓' : null],
  ];
  stages.push(...[
    ['doc', 'Documento', FileText, rep.content?.sections?.length ? '✓' : null],
    ['review', rep.consolidated ? 'Auditoria e exportação' : 'Revisão e exportação', ShieldCheck, rep.review ? `${rep.review.issues.filter((i) => i.state === 'aberto').length}` : null],
  ]);
  const showChat = stage === 'form' || stage === 'analysis';
  const wsClass = stage === 'sources' ? 'nochat' : '';
  const anySave = [save, docSave];
  const saveView = anySave.includes('error') ? ['err', <CloudOff key="i" size={15} />, 'Erro ao salvar']
    : anySave.includes('saving') || anySave.includes('pending') ? ['', <Loader2 key="i" size={15} style={{ animation: 'spin .8s linear infinite' }} />, 'Salvando…']
      : ['', <Cloud key="i" size={15} />, 'Tudo salvo'];

  return (
    <>
      <div className="ws-head">
        <Link to={`/pacientes/${rep.patient_id}`} className="icon-btn" aria-label="Voltar ao prontuário"><ArrowLeft size={20} /></Link>
        <div style={{ flex: 1, minWidth: 200 }}>
          <h1>{patientName}</h1>
          <small>{rep.consolidated ? `Relatório final (${kindLabel(rep.kind)}) · ${rep.sources?.length || 0} documento(s)` : kindLabel(rep.kind)} · {fmtDate(rep.assessment_date)} · {rep.template ? `modelo: ${rep.template.name}` : 'estrutura padrão'}{rep.reference ? ` · referência: ${kindLabel(rep.reference.kind)} de ${fmtDate(rep.reference.assessment_date)}` : ''}</small>
          {rep.questionnaires?.length > 0 && <small className="muted" style={{ display: 'block' }} title="Respostas usadas como relato (fonte de informação), não como conclusão clínica.">Questionários considerados como relato: {rep.questionnaires.map((f) => `${f.name} (${f.recipient === 'escola' ? 'escola' : f.relation || 'família'}, ${new Date(f.submitted_at).toLocaleDateString('pt-BR')})`).join(' · ')}</small>}
        </div>
        <span className={`save-ind ${saveView[0]}`} role="status">{saveView[1]}{saveView[2]}</span>
        <span className={`badge ${rep.status}`}>{STATUS_LABELS[rep.status]}</span>
        {!locked && <button className="icon-btn" onClick={() => setMeta(true)} aria-label="Detalhes do relatório" title="Detalhes do relatório"><Settings2 size={19} /></button>}
      </div>
      {rep.imported && <div className="banner" style={{ marginBottom: 14 }}><FileUp size={18} /><span style={{ flex: 1 }}>Avaliação importada de “{rep.imported.filename}” em {fmtDateTime(rep.imported.imported_at)}. O texto foi copiado do documento original, que está nos documentos do prontuário.</span>{rep.imported.file_id && <button className="btn sm" onClick={() => download(`/files/${rep.imported.file_id}`).catch(() => {})}>Baixar original</button>}</div>}
      {rep.auto_patient && !locked && (rep.auto_patient.created || rep.auto_patient.warnings?.length > 0) && (
        <div className={`banner ${rep.auto_patient.warnings?.length ? 'warn' : ''}`} style={{ marginBottom: 14 }}><AlertTriangle size={18} />
          <span style={{ flex: 1 }}>{rep.auto_patient.created ? <><b>{patientName}</b> foi cadastrada(o) automaticamente com os dados dos documentos (nome, nascimento, responsáveis, escola e diagnóstico, quando escritos). </> : <>Documentos associados a <b>{patientName}</b> ({rep.auto_patient.reasons?.join(', ')}). </>}
            {rep.auto_patient.warnings?.map((w, i) => <span key={i} style={{ display: 'block' }}>{w}</span>)}</span>
          <Link className="btn sm" to={`/pacientes/${rep.patient_id}`}>Conferir cadastro</Link>
        </div>
      )}
      {rep.reopened && rep.status === 'rascunho' && <div className="banner warn" style={{ marginBottom: 14 }}><AlertTriangle size={18} /><span>Este relatório final estava aprovado e foi reaberto em {fmtDateTime(rep.reopened.at)} porque chegaram novos documentos ({rep.reopened.reason}). A versão aprovada está no histórico de versões. Consolide novamente, gere e aprove.</span></div>}
      {locked && <div className="banner ok" style={{ marginBottom: 14 }}><Lock size={18} /><span style={{ flex: 1 }}>Relatório aprovado em {fmtDateTime(rep.approved_at)}. Para alterar, use "Reabrir para edição" na etapa de revisão.</span></div>}
      {rep.template?.formatting?.unmatched?.length > 0 && stage === 'doc' && <div className="banner warn" style={{ marginBottom: 14 }}><AlertTriangle size={18} />Alguns títulos do modelo não foram localizados no arquivo original ({rep.template.formatting.unmatched.join(', ')}); eles usarão a formatação do título mais próximo.</div>}
      {recover && (
        <div className="banner warn" style={{ marginBottom: 14 }}><AlertTriangle size={18} /><span style={{ flex: 1 }}>Há {Object.keys(recover.patch).length} alteração(ões) do formulário que não chegaram ao servidor ({fmtDateTime(recover.at)}).</span>
          <button className="btn sm" onClick={() => { update(recover.patch); setRecover(null); toast('Alterações recuperadas e enviadas.'); }}>Recuperar</button>
          <button className="btn ghost sm" onClick={() => { local.del(draftKey); setRecover(null); }}>Descartar</button>
        </div>
      )}
      <div className="tabs" role="tablist">
        {stages.map(([k, l, Icon, badge]) => (
          <button key={k} role="tab" aria-selected={stage === k} className={`tab ${stage === k ? 'on' : ''}`} onClick={() => { flushRef.current(); setStage(k); }}>
            <Icon size={17} />{l}{badge && <span className="count">{badge}</span>}
          </button>
        ))}
      </div>
      <div className={`ws ${showChat ? '' : 'nochat'} ${wsClass}`}>
        <div>
          {stage === 'sources' && <SourcesPanel rep={rep} reload={load} locked={locked} onNext={() => setStage('form')} />}
          {stage === 'form' && rep.consolidated && <ComplementHints rep={rep} values={values} update={update} locked={locked} />}
          {stage === 'form' && <AssessmentForm rep={rep} values={values} update={update} locked={locked} step={step} setStep={setStep} onFinish={() => { flushRef.current(); setStage(rep.consolidated ? 'doc' : 'analysis'); }} />}
          {stage === 'analysis' && <AnalysisPanel rep={rep} setRep={setRep} values={values} onValues={onValues} missing={rep.missing || []} locked={locked}
            goToField={(s) => { setStep(Math.max(0, rep.steps.indexOf(s))); setStage('form'); }} onNext={() => setStage('doc')} />}
          {stage === 'doc' && <DocumentEditor rep={rep} setRep={setRep} locked={locked} focusSection={focusSection} setSaveState={setDocSave} autoGen={autoGen} onAutoGenDone={() => setAutoGen(null)} />}
          {stage === 'review' && <ReviewPanel rep={rep} setRep={setRep} locked={locked} goToSection={(k) => { setFocusSection(k); setStage('doc'); setTimeout(() => setFocusSection(null), 1500); }} />}
        </div>
        {showChat && <ChatPanel rep={rep} open={chat} onClose={() => setChat(false)} onValues={onValues} locked={locked} />}
      </div>
      {showChat && !chat && <button className="btn ai fab" onClick={() => setChat(true)}><MessageSquareText size={18} />Registrar conversando</button>}
      {meta && <MetaModal rep={rep} onClose={() => setMeta(false)} onSaved={() => { setMeta(false); load(); }} onDeleted={() => nav(`/pacientes/${rep.patient_id}`)} confirm={confirm} />}
    </>
  );
}

// Na complementação do relatório consolidado: divergências e lacunas encontradas nos documentos.
function ComplementHints({ rep, values, update, locked }) {
  const c = rep.consolidation?.result;
  if (!c) return <div className="banner warn" style={{ marginBottom: 14 }}><AlertTriangle size={18} /><span>Os documentos ainda não foram consolidados. Volte à etapa "Documentos" e clique em "Consolidar informações".</span></div>;
  const ask = (text) => {
    const cur = values['complemento.esclarecimentos'] || '';
    update({ 'complemento.esclarecimentos': `${cur}${cur ? '\n' : ''}${text}: ` });
    setTimeout(() => document.querySelector('textarea[aria-label*="Esclarecimentos"], [id] textarea')?.focus(), 50);
  };
  if (!c.divergences?.length && !c.gaps?.length) return null;
  return (
    <section className="card stack" style={{ marginBottom: 14 }}>
      <h2 className="row"><HelpCircle size={19} />O que os documentos não esclarecem</h2>
      <small className="muted">Responda o que souber nos campos abaixo. A IA usa estas informações como complementação sua, sem atribuí-las aos documentos.</small>
      {c.divergences?.length > 0 && <div className="cblock warn"><b>Divergências entre documentos</b><ul>{c.divergences.map((d, i) => (
        <li key={i}><b>{d.description}:</b> {d.detail}{d.question_for_therapist && <> <i>— {d.question_for_therapist}</i></>}
          {!locked && <button className="btn sm ghost" style={{ marginLeft: 6 }} onClick={() => ask(d.description)}>Esclarecer</button>}</li>
      ))}</ul></div>}
      {c.gaps?.length > 0 && <div className="cblock"><b>Sem dados suficientes nos documentos</b><ul>{c.gaps.map((g, i) => <li key={i}><b>{g.area}:</b> {g.why}</li>)}</ul></div>}
    </section>
  );
}

function MetaModal({ rep, onClose, onSaved, onDeleted, confirm }) {
  const toast = useToast();
  const [f, setF] = useState({ assessment_date: rep.assessment_date, template_id: rep.template_id || '', reference_report_id: rep.reference_report_id || '', steps: rep.steps, title: rep.title || '' });
  const [templates, setTemplates] = useState([]);
  const [prior, setPrior] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get('/templates').then((t) => setTemplates(t.filter((x) => x.status === 'pronto'))).catch(() => {});
    get(`/patients/${rep.patient_id}/reports`).then((r) => setPrior(r.filter((x) => x.id !== rep.id))).catch(() => {});
  }, []); // eslint-disable-line
  const save = async () => {
    setBusy(true);
    try { await put(`/reports/${rep.id}/meta`, { ...f, template_id: f.template_id || null, reference_report_id: f.reference_report_id || null }); toast('Detalhes atualizados.'); onSaved(); }
    catch (e) { toast(e, 'err'); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!(await confirm({ title: 'Excluir relatório', message: 'O relatório, suas versões e a conversa com a IA serão excluídos definitivamente.', danger: true, confirmLabel: 'Excluir' }))) return;
    try { await del(`/reports/${rep.id}`, {}); toast('Relatório excluído.'); onDeleted(); } catch (e) { toast(e, 'err'); }
  };
  return (
    <Modal title="Detalhes do relatório" onClose={onClose} footer={<><button className="btn danger" onClick={remove} style={{ marginRight: 'auto' }}><Trash2 size={16} />Excluir</button><button className="btn ghost" onClick={onClose}>Cancelar</button><button className="btn primary" onClick={save} disabled={busy}>{busy ? <Spinner /> : 'Salvar'}</button></>}>
      <Field label="Título interno"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
      <div className="grid2">
        <Field label="Data da avaliação / documento"><input className="input" type="date" value={f.assessment_date || ''} onChange={(e) => setF({ ...f, assessment_date: e.target.value })} /></Field>
        <Field label="Modelo"><select className="select" value={f.template_id} onChange={(e) => setF({ ...f, template_id: e.target.value })}><option value="">Estrutura padrão do sistema</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({kindLabel(t.kind)})</option>)}</select></Field>
      </div>
      <Field label="Documento anterior de referência"><select className="select" value={f.reference_report_id} onChange={(e) => setF({ ...f, reference_report_id: e.target.value })}><option value="">Nenhum</option>{prior.map((r) => <option key={r.id} value={r.id}>{kindLabel(r.kind)} de {fmtDate(r.assessment_date)}</option>)}</select></Field>
      <div className="field"><span className="label">Etapas do preenchimento</span>
        <div className="chips">{STEP_ORDER.map((s) => <button type="button" key={s} className={`chip ${f.steps.includes(s) ? 'on' : ''}`} onClick={() => setF({ ...f, steps: f.steps.includes(s) ? f.steps.filter((x) => x !== s) : STEP_ORDER.filter((x) => x === s || f.steps.includes(x)) })}>{STEPS[s].label}</button>)}</div>
        <span className="hint">Remover uma etapa não apaga o que já foi preenchido nela.</span>
      </div>
    </Modal>
  );
}
