import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { FilePlus2, FileText, ChevronDown, Layers } from 'lucide-react';
import ConsolidatedFromFiles from '../components/ConsolidatedFromFiles.jsx';
import { get, post, fmtDate, fmtDateTime, todayISO } from '../api.js';
import { REPORT_KINDS, STATUS_LABELS, kindLabel, DEFAULT_STEPS, STEP_ORDER, STEPS } from '@shared/schema.js';
import { Modal, Field, Empty, Skeleton, useToast } from '../ui.jsx';

export default function Reports() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') || '';
  const [list, setList] = useState(null);
  const [modal, setModal] = useState(false);
  const [cons, setCons] = useState(false);
  const toast = useToast();
  useEffect(() => { setList(null); get(`/reports${status ? `?status=${status}` : ''}`).then(setList).catch((e) => toast(e, 'err')); }, [status]);
  return (
    <>
      <div className="page-head">
        <div><h1>Relatórios</h1><p>Avaliações, reavaliações e relatórios de evolução de todas as crianças.</p></div>
        <div className="row"><button className="btn" onClick={() => setCons(true)}><Layers size={18} />Relatório final da criança</button><button className="btn primary" onClick={() => setModal(true)}><FilePlus2 size={18} />Novo relatório</button></div>
      </div>
      <div className="card">
        <div className="seg" style={{ marginBottom: 10 }}>
          {[['', 'Todos'], ['rascunho', 'Em andamento'], ['em_revisao', 'Aguardando revisão'], ['aprovado', 'Aprovados']].map(([v, l]) => (
            <button key={v} className={`chip ${status === v ? 'on' : ''}`} onClick={() => setParams(v ? { status: v } : {})}>{l}</button>
          ))}
        </div>
        {!list ? <Skeleton lines={5} /> : list.length ? (
          <div className="list">
            {list.map((r) => (
              <Link key={r.id} to={`/relatorios/${r.id}`} className="list-item">
                <FileText size={20} className="muted" />
                <div className="grow"><div className="title">{r.patient_name}</div><small>{kindLabel(r.kind)} · {fmtDate(r.assessment_date)}{r.approved_at ? ` · aprovado em ${fmtDate(r.approved_at)}` : ` · editado ${fmtDateTime(r.updated_at)}`}</small></div>
                {r.progress != null && r.status === 'rascunho' && <div className="hide-mobile" style={{ width: 90 }}><div className="progress"><i style={{ width: `${r.progress}%` }} /></div></div>}
                {r.consolidated && <span className="badge pri hide-mobile">relatório final</span>}{r.imported && <span className="badge hide-mobile">importado</span>}<span className={`badge ${r.status}`}>{STATUS_LABELS[r.status]}</span>
              </Link>
            ))}
          </div>
        ) : <Empty icon={FileText} title="Nenhum relatório nesta situação" />}
      </div>
      {modal && <NewReport onClose={() => setModal(false)} />}
      {cons && <ConsolidatedFromFiles onClose={() => setCons(false)} />}
    </>
  );
}

export function NewReport({ onClose, patientId }) {
  const nav = useNavigate();
  const toast = useToast();
  const [patients, setPatients] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [prior, setPrior] = useState([]);
  const [f, setF] = useState({ patient_id: patientId || '', kind: 'avaliacao_inicial', template_id: '', assessment_date: todayISO(), reference_report_id: '', steps: DEFAULT_STEPS.avaliacao_inicial });
  const [adv, setAdv] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  useEffect(() => {
    get('/patients').then(setPatients).catch((e) => toast(e, 'err'));
    get('/templates').then((t) => setTemplates(t.filter((x) => x.status === 'pronto'))).catch(() => {});
  }, []);
  useEffect(() => {
    if (!f.patient_id) { setPrior([]); return; }
    get(`/patients/${f.patient_id}/reports`).then((r) => {
      setPrior(r);
      const last = r.find((x) => x.status === 'aprovado');
      if (last && !patientId && f.kind === 'avaliacao_inicial') setF((x) => ({ ...x, kind: 'reavaliacao', steps: DEFAULT_STEPS.reavaliacao }));
    }).catch(() => {});
  }, [f.patient_id]);
  const kindTemplates = templates.filter((t) => t.kind === f.kind);
  const tplDefault = kindTemplates.find((t) => t.is_default) || kindTemplates[0];
  const needsRef = ['reavaliacao', 'evolucao'].includes(f.kind);
  const approved = prior.filter((r) => r.status === 'aprovado');
  const create = async () => {
    if (!f.patient_id) return toast('Selecione a criança.', 'err');
    setBusy(true);
    try {
      const r = await post('/reports', { patient_id: f.patient_id, kind: f.kind, template_id: f.template_id || null, assessment_date: f.assessment_date, reference_report_id: f.reference_report_id || null, steps: f.steps });
      onClose(); nav(`/relatorios/${r.id}`);
    } catch (e) { toast(e, 'err'); } finally { setBusy(false); }
  };
  return (
    <Modal title="Novo relatório" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancelar</button><button className="btn primary" onClick={create} disabled={busy || !f.patient_id}>{busy ? 'Criando…' : 'Começar preenchimento'}</button></>}>
      <Field label="Criança">
        <select className="select" value={f.patient_id} onChange={(e) => set('patient_id', e.target.value)} disabled={!!patientId}>
          <option value="">{patients ? 'Selecione…' : 'Carregando…'}</option>
          {(patients || []).map((p) => <option key={p.id} value={p.id}>{p.name || p.identifier}{p.age ? ` — ${p.age}` : ''}</option>)}
        </select>
      </Field>
      <Field label="Tipo de documento">
        <div className="seg">{REPORT_KINDS.map((k) => <button type="button" key={k.v} className={`chip ${f.kind === k.v ? 'on' : ''}`} onClick={() => setF((x) => ({ ...x, kind: k.v, steps: DEFAULT_STEPS[k.v], template_id: '' }))}>{k.l}</button>)}</div>
      </Field>
      <div className="grid2">
        <Field label="Modelo de documento" hint={!kindTemplates.length ? 'Nenhum modelo deste tipo — será usada a estrutura padrão. Cadastre seus modelos em "Modelos de relatório".' : undefined}>
          <select className="select" value={f.template_id} onChange={(e) => set('template_id', e.target.value)}>
            <option value="">{tplDefault ? `Padrão: ${tplDefault.name}` : 'Estrutura padrão do sistema'}</option>
            {kindTemplates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            {templates.filter((t) => t.kind !== f.kind).map((t) => <option key={t.id} value={t.id}>{t.name} ({kindLabel(t.kind)})</option>)}
          </select>
        </Field>
        <Field label="Data da avaliação / documento"><input className="input" type="date" value={f.assessment_date} onChange={(e) => set('assessment_date', e.target.value)} /></Field>
      </div>
      {needsRef && (
        <Field label="Documento anterior de referência" hint="Usado apenas para contextualizar e comparar. Nada é copiado automaticamente para o novo documento.">
          <select className="select" value={f.reference_report_id} onChange={(e) => set('reference_report_id', e.target.value)}>
            <option value="">{approved[0] ? `Automático: ${kindLabel(approved[0].kind)} de ${fmtDate(approved[0].assessment_date)}` : 'Nenhum'}</option>
            {prior.map((r) => <option key={r.id} value={r.id}>{kindLabel(r.kind)} de {fmtDate(r.assessment_date)} ({STATUS_LABELS[r.status]})</option>)}
          </select>
        </Field>
      )}
      <button type="button" className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => setAdv(!adv)}><ChevronDown size={16} style={{ transform: adv ? 'rotate(180deg)' : 'none' }} />Etapas do preenchimento</button>
      {adv && (
        <div className="chips">
          {STEP_ORDER.map((s) => <button type="button" key={s} className={`chip ${f.steps.includes(s) ? 'on' : ''}`} onClick={() => set('steps', f.steps.includes(s) ? f.steps.filter((x) => x !== s) : STEP_ORDER.filter((x) => x === s || f.steps.includes(x)))}>{STEPS[s].label}</button>)}
        </div>
      )}
    </Modal>
  );
}
