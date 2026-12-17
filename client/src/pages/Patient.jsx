import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Pencil, Archive, ArchiveRestore, Trash2, FilePlus2, FileText, CalendarPlus, Target, GitCompare, FolderOpen, Clock, Sparkles, Plus, Upload, Download, Check, X, Wand2, ChevronDown, Layers, AlertTriangle } from 'lucide-react';
import { get, post, put, del, upload, download, fmtDate, fmtDateTime, todayISO } from '../api.js';
import { kindLabel, STATUS_LABELS, REPORT_KINDS } from '@shared/schema.js';
import { Modal, Field, Empty, Skeleton, AutoTextarea, Chips, Spinner, useAction, useConfirm, useToast } from '../ui.jsx';
import { PatientForm } from './Patients.jsx';
import { NewReport } from './Reports.jsx';
import PatientForms from '../components/PatientForms.jsx';

const WD = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const TABS = [['resumo', 'Resumo'], ['relatorios', 'Relatórios'], ['atendimentos', 'Atendimentos'], ['plano', 'Plano terapêutico'], ['questionarios', 'Questionários'], ['comparacoes', 'Comparações'], ['documentos', 'Documentos'], ['historico', 'Linha do tempo']];

export default function Patient() {
  const { id } = useParams();
  const [p, setP] = useState(null);
  const [reports, setReports] = useState([]);
  const [tab, setTab] = useState(() => (location.hash.slice(1) || 'resumo'));
  const [edit, setEdit] = useState(false);
  const [newRep, setNewRep] = useState(false);
  const [newCons, setNewCons] = useState(false);
  const [err, setErr] = useState(null);
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const load = () => Promise.all([get(`/patients/${id}`), get(`/patients/${id}/reports`)]).then(([a, b]) => { setP(a); setReports(b); }).catch(setErr);
  useEffect(() => { setP(null); load(); }, [id]); // eslint-disable-line
  useEffect(() => { history.replaceState(null, '', `#${tab}`); }, [tab]);
  // A assistente pode abrir uma aba específica e pedir atualização após registrar algo.
  const routeLoc = useLocation();
  useEffect(() => { const h = routeLoc.hash.slice(1); if (h && TABS.some(([k]) => k === h)) setTab(h); }, [routeLoc.hash, routeLoc.key]);
  const [rev, setRev] = useState(0);
  useEffect(() => { const h = (e) => { if (e.detail === 'patient') { load(); setRev((x) => x + 1); } }; window.addEventListener('to:refresh', h); return () => window.removeEventListener('to:refresh', h); }); // eslint-disable-line
  if (err) return <div className="card"><h2>Criança não encontrada</h2><p className="ink2">{err.message}</p><Link className="btn mt" to="/pacientes">Voltar</Link></div>;
  if (!p) return <div className="card"><Skeleton lines={6} /></div>;
  const name = p.name || p.identifier;
  const finalRep = reports.find((r) => r.consolidated);

  const archive = async () => {
    const a = p.status !== 'arquivado';
    if (a && !(await confirm({ title: 'Arquivar prontuário', message: 'O prontuário sai da lista de acompanhamento, mas todos os dados permanecem guardados e podem ser reativados.' }))) return;
    try { setP({ ...(await post(`/patients/${id}/archive`, { archive: a })) }); toast(a ? 'Prontuário arquivado.' : 'Prontuário reativado.'); } catch (e) { toast(e, 'err'); }
  };
  const remove = async () => {
    const typed = await confirm({ title: 'Excluir definitivamente', danger: true, confirmLabel: 'Excluir tudo', typeToConfirm: name,
      message: 'Serão excluídos o cadastro, relatórios, versões, atendimentos, objetivos, comparações e documentos desta criança. Esta ação não pode ser desfeita.\n\nVerifique antes o prazo de guarda de prontuários exigido pelo seu conselho profissional e pela legislação aplicável.' });
    if (!typed) return;
    try { await del(`/patients/${id}`, { confirm: typed }); toast('Prontuário excluído.'); nav('/pacientes'); } catch (e) { toast(e, 'err'); }
  };

  return (
    <>
      <div className="page-head">
        <div className="row nowrap" style={{ alignItems: 'center' }}>
          <span className="avatar" style={{ width: 48, height: 48, fontSize: 20 }}>{name[0]}</span>
          <div><h1>{name}</h1><p>{[p.age, p.diagnosis && `Diagnóstico informado: ${p.diagnosis}`].filter(Boolean).join(' · ')}{p.status === 'arquivado' && <span className="badge" style={{ marginLeft: 8 }}>arquivado</span>}</p></div>
        </div>
        <div className="row">
          <button className="btn" onClick={() => setEdit(true)}><Pencil size={17} />Editar cadastro</button>
          {finalRep ? <Link className="btn" to={`/relatorios/${finalRep.id}`}><Layers size={17} />Relatório final</Link> : <button className="btn" onClick={() => setNewCons(true)}><Layers size={17} />Relatório final</button>}
          <Link className="btn" to={`/importar?crianca=${p.id}`}><Upload size={17} />Importar avaliação</Link>
          <button className="btn primary" onClick={() => setNewRep(true)}><FilePlus2 size={17} />Novo relatório</button>
        </div>
      </div>
      <div className="tabs" role="tablist">{TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{l}{k === 'relatorios' && <span className="count">{reports.length}</span>}</button>)}</div>
      {tab === 'resumo' && <Summary p={p} reports={reports} onArchive={archive} onDelete={remove} setTab={setTab} finalRep={finalRep} onNewFinal={() => setNewCons(true)} />}
      {tab === 'relatorios' && <ReportsTab reports={reports} onNew={() => setNewRep(true)} onConsolidated={() => setNewCons(true)} patientId={p.id} />}
      {tab === 'atendimentos' && <Attendances key={rev} p={p} />}
      {tab === 'plano' && <Goals key={rev} p={p} reports={reports} />}
      {tab === 'questionarios' && <PatientForms p={p} />}
      {tab === 'comparacoes' && <Comparisons p={p} reports={reports} />}
      {tab === 'documentos' && <Documents p={p} />}
      {tab === 'historico' && <Timeline key={rev} p={p} />}
      {edit && <PatientForm patient={p} onClose={() => setEdit(false)} onSaved={(x) => setP(x)} />}
      {newRep && <NewReport patientId={p.id} onClose={() => setNewRep(false)} />}
      {newCons && <NewConsolidated patient={p} onClose={() => setNewCons(false)} />}
    </>
  );
}

function Summary({ p, reports, onArchive, onDelete, setTab, finalRep, onNewFinal }) {
  const last = reports.find((r) => r.status === 'aprovado' && !r.consolidated);
  const [busy, run] = useAction();
  return (
    <div className="grid2" style={{ alignItems: 'start' }}>
      <section className="card">
        <div className="card-head"><h2>Cadastro</h2></div>
        <dl className="kv">
          <dt>Nome</dt><dd>{p.name || '—'}</dd>
          {p.identifier && <><dt>Identificação</dt><dd>{p.identifier}</dd></>}
          <dt>Nascimento</dt><dd>{p.birthDate ? `${fmtDate(p.birthDate)} (${p.age})` : '—'}</dd>
          <dt>Responsáveis</dt><dd>{p.guardians?.length ? p.guardians.map((g, i) => <div key={i}>{g.name} <small>({g.relation}){g.phone ? ` · ${g.phone}` : ''}</small></div>) : '—'}</dd>
          <dt>Diagnóstico informado</dt><dd>{p.diagnosis || 'Não informado'}{p.diagnosisSource && <small> · {p.diagnosisSource}</small>}</dd>
          <dt>Escola</dt><dd>{p.school || '—'}</dd>
          <dt>Início do acompanhamento</dt><dd>{fmtDate(p.startDate) || '—'}</dd>
          <dt>Frequência</dt><dd>{p.frequency || '—'}</dd>
          <dt>Agenda</dt><dd>{p.schedule?.length ? p.schedule.map((x) => `${WD[x.weekday]} ${x.time}`).join(' · ') : '—'}</dd>
          <dt>Terapeuta responsável</dt><dd>{p.therapist || '—'}</dd>
          <dt>Próxima reavaliação</dt><dd>{fmtDate(p.nextReassessment) || 'calculada automaticamente'}</dd>
          <dt>Consentimento para IA</dt><dd>{p.consentAi?.granted ? `Registrado${p.consentAi.date ? ` em ${fmtDate(p.consentAi.date)}` : ''}` : 'Não registrado'}</dd>
        </dl>
        {p.notes && <><h3 className="mt">Informações complementares</h3><p className="pre ink2" style={{ marginTop: 6 }}>{p.notes}</p></>}
      </section>
      <div className="stack" style={{ gap: 18 }}>
        <section className="card stack" style={{ borderColor: 'var(--pri)' }}>
          <div className="card-head"><h2 className="row"><Layers size={19} />Relatório final</h2>{finalRep && <span className={`badge ${finalRep.status}`}>{STATUS_LABELS[finalRep.status]}</span>}</div>
          {finalRep ? <>
            <p className="ink2">Um único relatório reunindo todos os documentos e avaliações de {p.name || p.identifier}, no layout do seu modelo.{finalRep.has_content ? '' : ' Ainda não foi gerado.'}</p>
            <div className="row">
              <Link className="btn primary sm" to={`/relatorios/${finalRep.id}`}>Abrir</Link>
              {finalRep.has_content && <button className="btn sm" disabled={!!busy} onClick={() => run('w', () => download(`/reports/${finalRep.id}/export/docx`))}><Download size={15} />Word</button>}
              {finalRep.has_content && <button className="btn sm" disabled={!!busy} onClick={() => run('p', () => download(`/reports/${finalRep.id}/export/pdf`))}>{busy === 'p' ? <Spinner /> : <Download size={15} />}PDF</button>}
            </div>
          </> : <>
            <p className="ink2">Envie todos os documentos e avaliações desta criança para gerar um único relatório no layout do seu modelo.</p>
            <button className="btn primary sm" style={{ alignSelf: 'flex-start' }} onClick={onNewFinal}>Criar relatório final</button>
          </>}
        </section>
        <section className="card">
          <h2>Situação</h2>
          <p className="ink2" style={{ marginTop: 6 }}>{last ? <>Última avaliação aprovada: <Link to={`/relatorios/${last.id}`}>{kindLabel(last.kind)} de {fmtDate(last.assessment_date)}</Link></> : 'Nenhum relatório aprovado ainda.'}</p>
          <div className="row mt">
            <button className="btn sm" onClick={() => setTab('atendimentos')}><CalendarPlus size={16} />Registrar atendimento</button>
            <button className="btn sm" onClick={() => setTab('plano')}><Target size={16} />Plano terapêutico</button>
          </div>
        </section>
        <section className="card stack tight">
          <h2>Gestão do prontuário</h2>
          <button className="btn" style={{ alignSelf: 'flex-start' }} onClick={onArchive}>{p.status === 'arquivado' ? <><ArchiveRestore size={17} />Reativar prontuário</> : <><Archive size={17} />Arquivar (encerrar acompanhamento)</>}</button>
          <button className="btn danger" style={{ alignSelf: 'flex-start' }} onClick={onDelete}><Trash2 size={17} />Excluir definitivamente</button>
          <small className="muted">A exclusão definitiva atende a pedidos de eliminação de dados (LGPD), respeitados os prazos legais de guarda.</small>
        </section>
      </div>
    </div>
  );
}

function ReportsTab({ reports, onNew, onConsolidated, patientId }) {
  return (
    <section className="card">
      <div className="card-head"><h2>Relatórios e avaliações</h2><div className="row">{!reports.some((r) => r.consolidated) && <button className="btn sm" onClick={onConsolidated}><Layers size={16} />Relatório final</button>}<Link className="btn sm" to={`/importar?crianca=${patientId}`}><Upload size={16} />Importar</Link><button className="btn primary sm" onClick={onNew}><FilePlus2 size={16} />Novo</button></div></div>
      {reports.length ? <div className="list">{[...reports].sort((a, b) => (b.consolidated ? 1 : 0) - (a.consolidated ? 1 : 0)).map((r) => (
        <Link key={r.id} to={`/relatorios/${r.id}`} className="list-item"><FileText size={20} className="muted" />
          <div className="grow"><div className="title">{kindLabel(r.kind)} — {fmtDate(r.assessment_date)}</div><small>{r.approved_at ? `aprovado em ${fmtDate(r.approved_at)}` : `editado ${fmtDateTime(r.updated_at)}`}</small></div>
          {r.imported && <span className="badge hide-mobile">importado · fonte do relatório final</span>}{r.consolidated && <span className="badge pri">relatório final</span>}<span className={`badge ${r.status}`}>{STATUS_LABELS[r.status]}</span></Link>
      ))}</div> : <Empty icon={FileText} title="Nenhum relatório"><div className="row"><button className="btn primary sm" onClick={onNew}>Iniciar avaliação</button><Link className="btn sm" to={`/importar?crianca=${patientId}`}>Importar avaliação já realizada</Link></div></Empty>}
    </section>
  );
}

// ---------------- Atendimentos ----------------
function Attendances({ p }) {
  const [list, setList] = useState(null);
  const [form, setForm] = useState(null);
  const [goals, setGoals] = useState([]);
  const toast = useToast();
  const confirm = useConfirm();
  const load = () => get(`/patients/${p.id}/attendances`).then(setList).catch((e) => toast(e, 'err'));
  useEffect(() => { load(); get(`/patients/${p.id}/goals`).then((g) => setGoals(g.filter((x) => ['ativo', 'parcial'].includes(x.status)))).catch(() => {}); }, []); // eslint-disable-line
  const remove = async (a) => {
    if (!(await confirm({ title: 'Excluir registro', message: `Excluir o registro de ${fmtDate(a.session_date)}?`, danger: true, confirmLabel: 'Excluir' }))) return;
    await del(`/attendances/${a.id}`).then(load).catch((e) => toast(e, 'err'));
  };
  return (
    <section className="card">
      <div className="card-head"><h2>Registros de atendimento</h2><button className="btn primary sm" onClick={() => setForm({})}><CalendarPlus size={16} />Novo registro</button></div>
      {!list ? <Skeleton /> : list.length ? (
        <div className="list">{list.map((a) => (
          <div key={a.id} className="list-item" style={{ alignItems: 'flex-start' }}>
            <div style={{ width: 92 }}><b>{fmtDate(a.session_date)}</b>{a.duration && <div><small>{a.duration}</small></div>}{a.attended === false && <span className="badge err">falta</span>}{a.kind === 'nota' && <span className="badge">nota</span>}</div>
            <div className="grow stack tight">
              {a.activities && <div><small className="muted">Atividades:</small> {a.activities}</div>}
              {(a.observations_technical || a.observations) && <div className="pre">{a.observations_technical || a.observations}</div>}
              {a.achievements && <div><small className="muted">Conquistas:</small> {a.achievements}</div>}
              {a.difficulties && <div><small className="muted">Dificuldades:</small> {a.difficulties}</div>}
              {a.goalProgress?.length > 0 && <div className="chips">{a.goalProgress.map((g) => <span key={g.goal_id} className="badge">{g.text.slice(0, 50)} · {g.progress}</span>)}</div>}
            </div>
            <div className="row nowrap"><button className="icon-btn sm" onClick={() => setForm(a)} aria-label="Editar"><Pencil size={16} /></button><button className="icon-btn sm" onClick={() => remove(a)} aria-label="Excluir"><Trash2 size={16} /></button></div>
          </div>
        ))}</div>
      ) : <Empty icon={CalendarPlus} title="Nenhum atendimento registrado"><p>Os registros alimentam os relatórios de evolução.</p></Empty>}
      {form && <AttendanceForm p={p} a={form} goals={goals} onClose={() => setForm(null)} onSaved={() => { setForm(null); load(); }} />}
    </section>
  );
}

const PROGRESS = ['Sem progresso', 'Em progresso', 'Progresso significativo', 'Atingido'];
function AttendanceForm({ p, a, goals, onClose, onSaved }) {
  const [f, setF] = useState({ session_date: todayISO(), duration: '', attended: true, activities: '', observations: '', observations_technical: '', achievements: '', difficulties: '', family_notes: '', goalProgress: [], ...a });
  const [busy, run] = useAction();
  const [prop, setProp] = useState(null);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const gp = (g) => f.goalProgress.find((x) => x.goal_id === g.id)?.progress || '';
  const setGp = (g, v) => set('goalProgress', [...f.goalProgress.filter((x) => x.goal_id !== g.id), ...(v ? [{ goal_id: g.id, text: g.text, progress: v }] : [])]);
  const save = () => run('save', async () => {
    const { id, version, created_at, updated_at, summary, ...body } = f;
    if (a.id) await put(`/attendances/${a.id}`, body); else await post(`/patients/${p.id}/attendances`, body);
    onSaved();
  }, 'Registro salvo.');
  return (
    <Modal title={a.id ? 'Editar atendimento' : 'Novo atendimento'} onClose={onClose} size="lg" footer={<><button className="btn ghost" onClick={onClose}>Cancelar</button><button className="btn primary" onClick={save} disabled={!!busy}>Salvar</button></>}>
      <div className="grid3">
        <Field label="Data"><input className="input" type="date" value={f.session_date} onChange={(e) => set('session_date', e.target.value)} /></Field>
        <Field label="Duração"><input className="input" value={f.duration} onChange={(e) => set('duration', e.target.value)} placeholder="50 min" /></Field>
        <label className="check" style={{ alignSelf: 'end' }}><input type="checkbox" checked={f.attended === false} onChange={(e) => set('attended', !e.target.checked)} /><span>Falta / atendimento não realizado</span></label>
      </div>
      <Field label="Atividades e estratégias"><AutoTextarea value={f.activities} onChange={(v) => set('activities', v)} minRows={2} /></Field>
      <div className="field">
        <span className="label">Observações da sessão</span>
        <AutoTextarea value={f.observations} onChange={(v) => set('observations', v)} minRows={3} placeholder="Pode escrever em linguagem simples." />
        <button type="button" className="btn ai-soft sm" style={{ alignSelf: 'flex-start' }} disabled={!f.observations.trim() || !!busy} onClick={() => run('org', async () => setProp(await post(`/patients/${p.id}/attendances/organize`, { text: f.observations })))}>{busy === 'org' ? <Spinner /> : <Wand2 size={15} />}Organizar em texto técnico</button>
        {prop && <div className="proposal"><AutoTextarea value={prop.text} onChange={(v) => setProp({ ...prop, text: v })} minRows={3} /><div className="row"><button className="btn primary sm" onClick={() => { set('observations_technical', prop.text); setProp(null); }}><Check size={15} />Usar versão técnica</button><button className="btn ghost sm" onClick={() => setProp(null)}>Descartar</button></div></div>}
        {f.observations_technical && <Field label="Versão técnica"><AutoTextarea value={f.observations_technical} onChange={(v) => set('observations_technical', v)} minRows={2} /></Field>}
      </div>
      <div className="grid2">
        <Field label="Conquistas"><AutoTextarea value={f.achievements} onChange={(v) => set('achievements', v)} minRows={2} /></Field>
        <Field label="Dificuldades"><AutoTextarea value={f.difficulties} onChange={(v) => set('difficulties', v)} minRows={2} /></Field>
      </div>
      <Field label="Relato da família / escola"><AutoTextarea value={f.family_notes} onChange={(v) => set('family_notes', v)} minRows={1} /></Field>
      {goals.length > 0 && <div className="stack tight"><span className="label">Objetivos trabalhados</span>{goals.map((g) => <div key={g.id} className="stack tight" style={{ borderBottom: '1px solid var(--line)', paddingBottom: 8 }}><small>{g.text}</small><Chips options={PROGRESS} value={gp(g)} single onChange={(v) => setGp(g, v)} /></div>)}</div>}
    </Modal>
  );
}

// ---------------- Plano terapêutico ----------------
const TERMS = [['curto', 'Curto prazo'], ['medio', 'Médio prazo'], ['longo', 'Longo prazo']];
const GSTATUS = { ativo: 'Ativo', parcial: 'Parcialmente atingido', atingido: 'Atingido', suspenso: 'Suspenso', sugerido: 'Sugestão da IA' };

function Goals({ p, reports }) {
  const [list, setList] = useState(null);
  const [form, setForm] = useState(null);
  const [sug, setSug] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, run] = useAction();
  const load = () => get(`/patients/${p.id}/goals`).then(setList).catch((e) => toast(e, 'err'));
  useEffect(() => { load(); }, []); // eslint-disable-line
  const saveGoal = (g, patch) => run(`g-${g.id}`, async () => { const { id, created_at, updated_at, ...rest } = g; await put(`/goals/${g.id}`, { ...rest, ...patch }); await load(); });
  const remove = async (g) => { if (await confirm({ title: 'Excluir objetivo', message: g.text, danger: true, confirmLabel: 'Excluir' })) { await del(`/goals/${g.id}`).catch((e) => toast(e, 'err')); load(); } };
  if (!list) return <div className="card"><Skeleton /></div>;
  const suggested = list.filter((g) => g.status === 'sugerido');
  const plan = list.filter((g) => g.status !== 'sugerido');
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="row">
        <button className="btn primary" onClick={() => setForm({ term: 'curto', status: 'ativo', text: '', domain: '', measure: '', functional_link: '', strategies: [], target_date: '', notes: [] })}><Plus size={17} />Novo objetivo</button>
        <button className="btn ai" onClick={() => setSug(true)} disabled={!reports.length}><Sparkles size={17} />Sugerir objetivos com IA</button>
      </div>
      {suggested.length > 0 && (
        <section className="card stack">
          <div><h2>Sugestões para revisão</h2><p className="ink2">Nenhuma sugestão entra no plano sem sua aprovação.</p></div>
          {suggested.map((g) => (
            <div key={g.id} className="proposal">
              <div className="row"><span className="badge">{TERMS.find((t) => t[0] === g.term)?.[1]}</span>{g.domain && <span className="badge">{g.domain}</span>}</div>
              <b style={{ fontSize: 15 }}>{g.text}</b>
              {g.measure && <small><b>Critério:</b> {g.measure}</small>}
              {g.functional_link && <small><b>Participação:</b> {g.functional_link}</small>}
              {g.strategies?.length > 0 && <small><b>Estratégias:</b> {g.strategies.join('; ')}</small>}
              <div className="row"><button className="btn primary sm" onClick={() => saveGoal(g, { status: 'ativo' })} disabled={!!busy}><Check size={15} />Aprovar</button><button className="btn sm" onClick={() => setForm(g)}><Pencil size={15} />Editar e aprovar</button><button className="btn ghost sm" onClick={() => remove(g)}><X size={15} />Descartar</button></div>
            </div>
          ))}
        </section>
      )}
      {TERMS.map(([t, label]) => {
        const items = plan.filter((g) => g.term === t);
        return (
          <section key={t} className="card">
            <div className="card-head"><h2>{label}</h2><small>{items.length} objetivo(s)</small></div>
            {items.length ? <div className="list">{items.map((g) => (
              <div key={g.id} className="list-item" style={{ alignItems: 'flex-start' }}>
                <Target size={19} style={{ color: g.status === 'atingido' ? 'var(--ok)' : 'var(--pri)', marginTop: 3 }} />
                <div className="grow stack tight">
                  <b style={{ textDecoration: g.status === 'suspenso' ? 'line-through' : 'none' }}>{g.text}</b>
                  {g.measure && <small><b>Critério:</b> {g.measure}</small>}
                  {g.strategies?.length > 0 && <small><b>Estratégias:</b> {g.strategies.join('; ')}</small>}
                  {g.notes?.length > 0 && <details><summary><small>{g.notes.length} anotação(ões) de progresso</small></summary>{g.notes.map((n, i) => <div key={i}><small><b>{fmtDate(n.date)}</b> {n.text}</small></div>)}</details>}
                </div>
                <div className="stack tight" style={{ alignItems: 'flex-end' }}>
                  <select className="select" style={{ minHeight: 34, padding: '4px 8px', fontSize: 14, width: 'auto' }} value={g.status} onChange={(e) => saveGoal(g, { status: e.target.value })} aria-label="Situação">{['ativo', 'parcial', 'atingido', 'suspenso'].map((s) => <option key={s} value={s}>{GSTATUS[s]}</option>)}</select>
                  <div className="row nowrap"><button className="icon-btn sm" onClick={() => setForm(g)} aria-label="Editar"><Pencil size={15} /></button><button className="icon-btn sm" onClick={() => remove(g)} aria-label="Excluir"><Trash2 size={15} /></button></div>
                </div>
              </div>
            ))}</div> : <p className="muted">Nenhum objetivo.</p>}
          </section>
        );
      })}
      {form && <GoalForm p={p} g={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); load(); }} />}
      {sug && <SuggestGoals p={p} reports={reports} onClose={() => setSug(false)} onDone={() => { setSug(false); load(); }} />}
    </div>
  );
}

function GoalForm({ p, g, onClose, onSaved }) {
  const [f, setF] = useState({ ...g, strategiesText: (g.strategies || []).join('\n'), status: g.status === 'sugerido' ? 'ativo' : g.status });
  const [note, setNote] = useState('');
  const [busy, run] = useAction();
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const save = () => run('s', async () => {
    const { id, created_at, updated_at, strategiesText, ...rest } = f;
    const body = { ...rest, strategies: strategiesText.split('\n').map((s) => s.trim()).filter(Boolean), notes: note.trim() ? [...(f.notes || []), { date: todayISO(), text: note.trim() }] : f.notes || [] };
    if (g.id) await put(`/goals/${g.id}`, body); else await post(`/patients/${p.id}/goals`, body);
    onSaved();
  }, 'Objetivo salvo.');
  return (
    <Modal title={g.id ? 'Editar objetivo' : 'Novo objetivo'} onClose={onClose} size="lg" footer={<><button className="btn ghost" onClick={onClose}>Cancelar</button><button className="btn primary" onClick={save} disabled={!!busy || f.text.trim().length < 3}>Salvar</button></>}>
      <Field label="Objetivo" hint="Funcional e, sempre que possível, mensurável."><AutoTextarea value={f.text} onChange={(v) => set('text', v)} minRows={2} /></Field>
      <div className="grid3">
        <Field label="Prazo"><select className="select" value={f.term} onChange={(e) => set('term', e.target.value)}>{TERMS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Situação"><select className="select" value={f.status} onChange={(e) => set('status', e.target.value)}>{['ativo', 'parcial', 'atingido', 'suspenso'].map((s) => <option key={s} value={s}>{GSTATUS[s]}</option>)}</select></Field>
        <Field label="Data-alvo"><input className="input" type="date" value={f.target_date || ''} onChange={(e) => set('target_date', e.target.value)} /></Field>
      </div>
      <div className="grid2">
        <Field label="Domínio"><input className="input" value={f.domain} onChange={(e) => set('domain', e.target.value)} placeholder="Ex.: modulação tátil; práxis" /></Field>
        <Field label="Critério de mensuração"><input className="input" value={f.measure} onChange={(e) => set('measure', e.target.value)} placeholder="Ex.: em 3 de 4 sessões consecutivas" /></Field>
      </div>
      <Field label="Relação com a participação"><input className="input" value={f.functional_link} onChange={(e) => set('functional_link', e.target.value)} /></Field>
      <Field label="Estratégias e possibilidades de intervenção" hint="Uma por linha."><AutoTextarea value={f.strategiesText} onChange={(v) => set('strategiesText', v)} minRows={2} /></Field>
      {g.id && <Field label="Nova anotação de progresso (opcional)"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></Field>}
    </Modal>
  );
}

function SuggestGoals({ p, reports, onClose, onDone }) {
  const withContent = reports.filter((r) => r.has_content);
  const [rid, setRid] = useState((withContent.find((r) => r.status === 'aprovado') || withContent[0] || reports[0])?.id || '');
  const [focus, setFocus] = useState('');
  const [busy, run] = useAction();
  return (
    <Modal title="Sugerir objetivos com IA" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancelar</button><button className="btn ai" disabled={!rid || !!busy} onClick={() => run('s', async () => { await post(`/patients/${p.id}/goals/suggest`, { report_id: rid, focus }); onDone(); }, 'Sugestões geradas — revise e aprove.')}>{busy ? <><Spinner />Gerando…</> : <><Sparkles size={17} />Gerar sugestões</>}</button></>}>
      <Field label="Basear no relatório"><select className="select" value={rid} onChange={(e) => setRid(e.target.value)}>{reports.map((r) => <option key={r.id} value={r.id}>{kindLabel(r.kind)} de {fmtDate(r.assessment_date)} ({STATUS_LABELS[r.status]})</option>)}</select></Field>
      <Field label="Foco (opcional)"><input className="input" value={focus} onChange={(e) => setFocus(e.target.value)} placeholder="Ex.: alimentação e participação escolar" /></Field>
      <p className="hint">As sugestões consideram os registros e o texto do relatório escolhido, sem repetir objetivos já existentes.</p>
    </Modal>
  );
}

// ---------------- Comparação ----------------
function Comparisons({ p, reports }) {
  const usable = reports.filter((r) => r.has_content);
  const [list, setList] = useState(null);
  const [a, setA] = useState(usable[1]?.id || '');
  const [b, setB] = useState(usable[0]?.id || '');
  const [busy, run] = useAction();
  const [openId, setOpenId] = useState(null);
  const toast = useToast();
  const load = () => get(`/patients/${p.id}/comparisons`).then((l) => { setList(l); if (l[0]) setOpenId((x) => x || l[0].id); }).catch((e) => toast(e, 'err'));
  useEffect(() => { load(); }, []); // eslint-disable-line
  const go = () => run('c', async () => { const r = await post(`/patients/${p.id}/comparisons`, { report_a: a, report_b: b }); setOpenId(r.id); await load(); }, 'Comparação concluída.');
  return (
    <div className="stack" style={{ gap: 18 }}>
      <section className="card stack">
        <h2>Comparar dois documentos</h2>
        {usable.length < 2 ? <p className="muted">São necessários dois documentos com texto gerado para comparar.</p> : (
          <div className="row" style={{ alignItems: 'flex-end' }}>
            {[[a, setA, 'Documento A'], [b, setB, 'Documento B']].map(([v, s, l]) => (
              <Field key={l} label={l}><select className="select" value={v} onChange={(e) => s(e.target.value)}>{usable.map((r) => <option key={r.id} value={r.id}>{kindLabel(r.kind)} de {fmtDate(r.assessment_date)}</option>)}</select></Field>
            ))}
            <button className="btn ai" onClick={go} disabled={!!busy || a === b}>{busy ? <><Spinner />Comparando…</> : <><GitCompare size={17} />Comparar</>}</button>
          </div>
        )}
        <small className="muted">A comparação se baseia somente no texto e nas datas de cada documento; ausência de menção não é tratada como evolução.</small>
      </section>
      {list?.map((c) => (
        <section key={c.id} className="card">
          <button className="group-head" style={{ padding: 0, minHeight: 0 }} onClick={() => setOpenId(openId === c.id ? null : c.id)}>
            <GitCompare size={18} /><h3>{kindLabel(c.older.kind)} ({fmtDate(c.older.date)}) → {kindLabel(c.newer.kind)} ({fmtDate(c.newer.date)})</h3><small>{fmtDateTime(c.created_at)}</small><ChevronDown size={18} />
          </button>
          {openId === c.id && <CompareResult c={c} onDelete={async () => { await del(`/comparisons/${c.id}`); load(); }} />}
        </section>
      ))}
    </div>
  );
}

function CompareResult({ c, onDelete }) {
  const r = c.result;
  const blocks = [['developed', 'Habilidades desenvolvidas'], ['improvements', 'Evoluções observadas'], ['persistent', 'Dificuldades persistentes'], ['new_difficulties', 'Novas dificuldades'], ['participation_changes', 'Mudanças na participação ocupacional'], ['goal_changes', 'Alterações nos objetivos']];
  return (
    <div className="stack mt">
      <p className="pre">{r.summary}</p>
      {blocks.map(([k, l]) => r[k]?.length ? (
        <div key={k}><h3>{l}</h3>
          <div className="scroll"><table className="tbl"><thead><tr><th>Aspecto</th><th>{fmtDate(c.older.date)}</th><th>{fmtDate(c.newer.date)}</th></tr></thead>
            <tbody>{r[k].map((it, i) => <tr key={i}><td><b>{it.item}</b></td><td>{it.before}</td><td>{it.after}</td></tr>)}</tbody></table></div>
        </div>
      ) : null)}
      {r.limitations?.length > 0 && <div className="banner"><div><b>Limitações</b><ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{r.limitations.map((l, i) => <li key={i}>{l}</li>)}</ul></div></div>}
      <button className="btn ghost sm danger" style={{ alignSelf: 'flex-start' }} onClick={onDelete}><Trash2 size={15} />Excluir comparação</button>
    </div>
  );
}

// ---------------- Documentos ----------------
function Documents({ p }) {
  const [list, setList] = useState(null);
  const [f, setF] = useState({ title: '', docDate: '', description: '', file: null });
  const [busy, run] = useAction();
  const confirm = useConfirm();
  const load = () => get(`/patients/${p.id}/files`).then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, []); // eslint-disable-line
  const send = () => run('up', async () => { await upload(`/patients/${p.id}/files`, f.file, { title: f.title || f.file.name, docDate: f.docDate, description: f.description }); setF({ title: '', docDate: '', description: '', file: null }); await load(); }, 'Documento anexado.');
  return (
    <div className="grid2" style={{ alignItems: 'start' }}>
      <section className="card">
        <h2>Documentos do prontuário</h2>
        {!list ? <Skeleton /> : list.length ? <div className="list mt">{list.map((d) => (
          <div key={d.id} className="list-item"><FolderOpen size={19} className="muted" />
            <div className="grow"><div className="title">{d.title}</div><small>{[fmtDate(d.doc_date), d.filename, `${Math.ceil(d.size / 1024)} KB`].filter(Boolean).join(' · ')}</small>{d.description && <div><small>{d.description}</small></div>}</div>
            <button className="icon-btn sm" onClick={() => run('dl', () => download(`/files/${d.file_id}`))} aria-label="Baixar"><Download size={16} /></button>
            <button className="icon-btn sm" onClick={async () => { if (await confirm({ title: 'Excluir documento', message: d.title, danger: true, confirmLabel: 'Excluir' })) { await del(`/patients/${p.id}/files/${d.id}`); load(); } }} aria-label="Excluir"><Trash2 size={16} /></button>
          </div>
        ))}</div> : <Empty icon={FolderOpen} title="Nenhum documento anexado"><p>Laudos, relatórios de outros profissionais e avaliações anteriores.</p></Empty>}
      </section>
      <section className="card stack">
        <h2>Anexar documento</h2>
        <input className="input" type="file" onChange={(e) => setF({ ...f, file: e.target.files?.[0] || null })} accept=".pdf,.doc,.docx,.png,.jpg,.jpeg" />
        <Field label="Título"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Ex.: Laudo neuropediátrico" /></Field>
        <Field label="Data do documento"><input className="input" type="date" value={f.docDate} onChange={(e) => setF({ ...f, docDate: e.target.value })} /></Field>
        <Field label="Descrição"><AutoTextarea value={f.description} onChange={(v) => setF({ ...f, description: v })} minRows={1} /></Field>
        <button className="btn primary" disabled={!f.file || !!busy} onClick={send}>{busy === 'up' ? <Spinner /> : <Upload size={17} />}Anexar</button>
        <small className="muted">Arquivos ficam criptografados no servidor.</small>
      </section>
    </div>
  );
}

// ---------------- Linha do tempo ----------------
function Timeline({ p }) {
  const [list, setList] = useState(null);
  useEffect(() => { get(`/patients/${p.id}/timeline`).then(setList).catch(() => setList([])); }, [p.id]);
  if (!list) return <div className="card"><Skeleton /></div>;
  const icon = { report: FileText, session: Clock, goal: Target, document: FolderOpen, comparison: GitCompare };
  return (
    <section className="card">
      {list.length ? <div className="timeline">{list.map((i) => {
        const Icon = icon[i.type];
        const inner = <><div className="row nowrap"><Icon size={16} className="muted" /><b>{i.title}</b>{i.status && <span className={`badge ${i.status}`}>{STATUS_LABELS[i.status] || GSTATUS[i.status] || i.status}</span>}</div><small className="muted">{fmtDate(i.date)}</small>{i.summary && <div className="ink2" style={{ fontSize: 14 }}>{i.summary}</div>}</>;
        return <div key={`${i.type}-${i.id}`} className={`tl-item ${i.type}`}>{i.type === 'report' ? <Link to={`/relatorios/${i.id}`} style={{ color: 'inherit', textDecoration: 'none' }}>{inner}</Link> : inner}</div>;
      })}</div> : <Empty icon={Clock} title="Nada registrado ainda" />}
    </section>
  );
}

// ---------------- Relatório consolidado (vários documentos → um relatório) ----------------
function NewConsolidated({ patient, onClose }) {
  const nav = useNavigate();
  const [templates, setTemplates] = useState([]);
  const [f, setF] = useState({ kind: 'avaliacao_inicial', template_id: '', assessment_date: todayISO() });
  const [busy, run] = useAction();
  useEffect(() => { get('/templates').then((t) => { const ready = t.filter((x) => x.status === 'pronto'); setTemplates(ready); const d = ready.find((x) => x.is_default) || ready[0]; if (d) setF((x) => ({ ...x, template_id: d.id, kind: d.kind })); }).catch(() => {}); }, []);
  const create = () => run('c', async () => { const r = await post('/reports/consolidated', { patient_id: patient.id, ...f, template_id: f.template_id || null }); nav(`/relatorios/${r.id}`); });
  const tplPdf = templates.find((t) => t.id === f.template_id)?.source_type === 'pdf';
  return (
    <Modal title="Relatório final" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={!!busy} onClick={create}>{busy ? <Spinner /> : 'Criar e enviar documentos'}</button></>}>
      <p className="ink2">Envie todos os documentos e avaliações de <b>{patient.name || patient.identifier}</b>. A IA lê cada um por inteiro, cruza as informações, você complementa o que faltar e recebe um único relatório no seu modelo, para revisar e editar livremente.</p>
      <Field label="Modelo de relatório" hint={templates.length ? 'O relatório segue a estrutura, a linguagem e o padrão de escrita deste modelo.' : 'Nenhum modelo cadastrado: será usada a estrutura padrão. Cadastre seu modelo em "Modelos de relatório" para o resultado seguir o seu padrão.'}>
        <select className="input" value={f.template_id} onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); setF({ ...f, template_id: e.target.value, kind: t?.kind || f.kind }); }}>
          <option value="">Estrutura padrão do sistema</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({kindLabel(t.kind)})</option>)}
        </select>
      </Field>
      {tplPdf && <div className="banner warn"><AlertTriangle size={18} /><span>Este modelo está em PDF: o texto segue sua estrutura e escrita, mas o layout exato (fontes, cores, cabeçalho) só é reproduzido com o modelo em Word. Envie a versão .docx em "Modelos de relatório".</span></div>}
      <div className="grid2">
        <Field label="Tipo de documento"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{REPORT_KINDS.map((k) => <option key={k.v} value={k.v}>{k.l}</option>)}</select></Field>
        <Field label="Data do relatório"><input className="input" type="date" value={f.assessment_date} onChange={(e) => setF({ ...f, assessment_date: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}
