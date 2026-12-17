import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { UserPlus, FilePlus2, CalendarClock, FileText, Download, CheckCircle2, ClipboardList } from 'lucide-react';
import { get, fmtDate, fmtDateTime } from '../api.js';
import { kindLabel, STATUS_LABELS } from '@shared/schema.js';
import { Empty, Skeleton, useToast } from '../ui.jsx';
import { useAuth } from '../App.jsx';
import { PatientForm } from './Patients.jsx';
import { NewReport } from './Reports.jsx';

export default function Dashboard() {
  const [d, setD] = useState(null);
  const [modal, setModal] = useState(null);
  const { user } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const load = () => get('/system/dashboard').then(setD).catch((e) => toast(e, 'err'));
  useEffect(() => { load(); }, []);
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite';
  return (
    <>
      <div className="page-head">
        <div><h1>{hello}, {user.name.split(' ')[0]}</h1><p>{new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}</p></div>
        <div className="row">
          <button className="btn" onClick={() => setModal('patient')}><UserPlus size={18} />Nova criança</button>
          <button className="btn primary" onClick={() => setModal('report')}><FilePlus2 size={18} />Novo relatório</button>
        </div>
      </div>
      {!d ? <div className="card"><Skeleton lines={4} /></div> : (
        <div className="stack" style={{ gap: 18 }}>
          <div className="grid4">
            <Link to="/pacientes" className="card stat"><b>{d.counts.patients}</b><span>crianças em acompanhamento</span></Link>
            <Link to="/relatorios?status=rascunho" className="card stat"><b>{d.counts.rascunho}</b><span>relatórios em andamento</span></Link>
            <Link to="/relatorios?status=em_revisao" className="card stat"><b>{d.counts.em_revisao}</b><span>aguardando revisão</span></Link>
            <Link to="/relatorios?status=aprovado" className="card stat"><b>{d.counts.aprovado}</b><span>relatórios finalizados</span></Link>
          </div>
          {d.counts.imports_review > 0 && (
            <Link to="/importar" className="banner warn" style={{ textDecoration: 'none' }}><span style={{ flex: 1 }}><b>{d.counts.imports_review} avaliação(ões) importada(s)</b> aguardando sua revisão antes de entrar no prontuário.</span><span className="btn sm">Revisar</span></Link>
          )}
          {(d.counts.forms_answered > 0 || d.counts.forms_to_confer > 0 || d.counts.forms_to_approve > 0) && (
            <Link to="/questionarios" className="banner ai" style={{ textDecoration: 'none', alignItems: 'center' }}>
              <span style={{ flex: 1 }}><b>Questionários:</b> {[d.counts.forms_answered > 0 && `${d.counts.forms_answered} respondido(s) pela família aguardando você`, d.counts.forms_to_approve > 0 && `${d.counts.forms_to_approve} documento(s) preenchido(s) para aprovar`, d.counts.forms_to_confer > 0 && `${d.counts.forms_to_confer} documento(s) da biblioteca para conferir`].filter(Boolean).join(' · ')}.</span>
              <span className="btn sm">Abrir</span>
            </Link>
          )}
          <div className="grid2" style={{ alignItems: 'start' }}>
            <section className="card">
              <div className="card-head"><h2>Continuar de onde parou</h2><Link to="/relatorios" className="btn ghost sm">Ver todos</Link></div>
              {d.recent.length ? (
                <div className="list">
                  {d.recent.map((r) => (
                    <Link key={r.id} to={`/relatorios/${r.id}`} className="list-item">
                      <FileText size={20} className="muted" />
                      <div className="grow"><div className="title">{r.patient_name}</div><small>{kindLabel(r.kind)} · {fmtDate(r.assessment_date)} · editado {fmtDateTime(r.updated_at)}</small></div>
                      <span className={`badge ${r.status}`}>{STATUS_LABELS[r.status]}</span>
                    </Link>
                  ))}
                </div>
              ) : <Empty icon={ClipboardList} title="Nenhum relatório ainda"><button className="btn primary sm" onClick={() => setModal('report')}>Começar um relatório</button></Empty>}
            </section>
            <div className="stack" style={{ gap: 18 }}>
              <section className="card">
                <div className="card-head"><h2>Próximas reavaliações</h2><small>próximos 90 dias</small></div>
                {d.upcoming.length ? (
                  <div className="list">
                    {d.upcoming.map((u) => (
                      <Link key={u.patient_id} to={`/pacientes/${u.patient_id}`} className="list-item">
                        <CalendarClock size={20} className={u.overdue ? '' : 'muted'} style={u.overdue ? { color: 'var(--err)' } : undefined} />
                        <div className="grow"><div className="title">{u.name}</div><small>{u.source}</small></div>
                        <span className={`badge ${u.overdue ? 'err' : 'pri'}`}>{u.overdue ? 'vencida ' : ''}{fmtDate(u.due)}</span>
                      </Link>
                    ))}
                  </div>
                ) : <p className="muted">Nenhuma reavaliação prevista. As datas vêm do cadastro ou são calculadas a partir da última avaliação aprovada.</p>}
              </section>
              <section className="card">
                <div className="card-head"><h2>Histórico de documentos</h2></div>
                {d.documents.length ? (
                  <div className="list">
                    {d.documents.map((x, i) => (
                      <Link key={i} to={`/relatorios/${x.report_id}`} className="list-item">
                        {x.action === 'report.approve' ? <CheckCircle2 size={19} style={{ color: 'var(--ok)' }} /> : <Download size={19} className="muted" />}
                        <div className="grow"><div className="title">{x.patient_name}</div><small>{x.kind} · {x.action === 'report.approve' ? 'aprovado' : `exportado em ${String(x.format || '').toUpperCase()}`}</small></div>
                        <small className="nowrap">{fmtDateTime(x.at)}</small>
                      </Link>
                    ))}
                  </div>
                ) : <p className="muted">Aprovações e exportações aparecerão aqui.</p>}
              </section>
              <section className="card row between"><span className="ink2">Atendimentos registrados nos últimos 30 dias</span><b style={{ fontSize: 22 }}>{d.counts.sessions30}</b></section>
            </div>
          </div>
        </div>
      )}
      {modal === 'patient' && <PatientForm onClose={() => setModal(null)} onSaved={(p) => nav(`/pacientes/${p.id}`)} />}
      {modal === 'report' && <NewReport onClose={() => setModal(null)} />}
    </>
  );
}
