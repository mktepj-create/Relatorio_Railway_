import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { UserPlus, Users, Plus, Trash2 , FileUp} from 'lucide-react';
import ConsolidatedFromFiles from '../components/ConsolidatedFromFiles.jsx';
import { get, post, put, fmtDate } from '../api.js';
import { ageAt } from '@shared/schema.js';
import { Modal, Field, Empty, Skeleton, AutoTextarea, useToast } from '../ui.jsx';
import { useAuth } from '../App.jsx';

export default function Patients() {
  const [list, setList] = useState(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('ativo');
  const [form, setForm] = useState(false);
  const [cons, setCons] = useState(false);
  const nav = useNavigate();
  const toast = useToast();
  useEffect(() => { setList(null); get(`/patients?status=${status}`).then(setList).catch((e) => toast(e, 'err')); }, [status]);
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const shown = useMemo(() => (list || []).filter((p) => !q || norm(p.name).includes(norm(q)) || norm(p.identifier).includes(norm(q)) || p.guardians?.some((g) => norm(g.name).includes(norm(q)))), [list, q]);
  return (
    <>
      <div className="page-head">
        <div><h1>Crianças</h1><p>Prontuários individuais com avaliações, relatórios, atendimentos e objetivos.</p></div>
        <div className="row"><button className="btn" onClick={() => setCons(true)} title="Envie os documentos: a criança é cadastrada automaticamente"><FileUp size={18} />Cadastrar pelos documentos</button><button className="btn primary" onClick={() => setForm(true)}><UserPlus size={18} />Nova criança</button></div>
      </div>
      {cons && <ConsolidatedFromFiles onClose={() => setCons(false)} />}
      <div className="card">
        <div className="row" style={{ marginBottom: 10 }}>
          <input className="input" style={{ maxWidth: 360 }} placeholder="Filtrar por nome, identificação ou responsável" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="seg">
            {[['ativo', 'Em acompanhamento'], ['arquivado', 'Arquivadas'], ['todos', 'Todas']].map(([v, l]) => <button key={v} className={`chip ${status === v ? 'on' : ''}`} onClick={() => setStatus(v)}>{l}</button>)}
          </div>
        </div>
        {!list ? <Skeleton lines={5} /> : shown.length ? (
          <div className="list">
            {shown.map((p) => (
              <Link key={p.id} to={`/pacientes/${p.id}`} className="list-item">
                <span className="avatar">{(p.name || p.identifier || '?')[0]}</span>
                <div className="grow">
                  <div className="title">{p.name || p.identifier}{p.status === 'arquivado' && <span className="badge" style={{ marginLeft: 8 }}>arquivada</span>}</div>
                  <small>{[p.age, p.diagnosis && `Diagnóstico informado: ${p.diagnosis}`].filter(Boolean).join(' · ') || 'Sem dados complementares'}</small>
                </div>
                <div className="right hide-mobile"><small>{p.reports_count} {p.reports_count === 1 ? 'relatório' : 'relatórios'}</small><br /><small>{p.last_session ? `último atendimento ${fmtDate(p.last_session)}` : ''}</small></div>
              </Link>
            ))}
          </div>
        ) : <Empty icon={Users} title={q ? 'Nenhuma criança corresponde à busca' : 'Nenhuma criança cadastrada'}>{!q && <button className="btn primary sm" onClick={() => setForm(true)}>Cadastrar a primeira</button>}</Empty>}
      </div>
      {form && <PatientForm onClose={() => setForm(false)} onSaved={(p) => nav(`/pacientes/${p.id}`)} />}
    </>
  );
}

const blank = (therapist) => ({ schedule: [], name: '', identifier: '', birthDate: '', sex: '', guardians: [{ name: '', relation: 'mãe', phone: '', email: '' }], diagnosis: '', diagnosisSource: '', school: '', startDate: '', frequency: '', therapist, notes: '', nextReassessment: '', consentAi: { granted: false, date: '', notes: '' } });

export function PatientForm({ patient, onClose, onSaved }) {
  const { user } = useAuth();
  const [f, setF] = useState(() => (patient ? { ...blank(''), ...patient, guardians: patient.guardians?.length ? patient.guardians : blank('').guardians } : blank(user.name)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const toast = useToast();
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const age = ageAt(f.birthDate);
  const setG = (i, k, v) => set('guardians', f.guardians.map((g, j) => (j === i ? { ...g, [k]: v } : g)));
  const save = async (e) => {
    e?.preventDefault();
    setErr('');
    if (!f.name.trim() && !f.identifier.trim()) return setErr('Informe o nome ou uma identificação da criança.');
    setBusy(true);
    try {
      const body = { ...f, guardians: f.guardians.filter((g) => g.name.trim() || g.phone.trim()) };
      const r = patient ? await put(`/patients/${patient.id}`, body) : await post('/patients', body);
      toast(patient ? 'Cadastro atualizado.' : 'Criança cadastrada.');
      onSaved?.(r);
      onClose();
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  };
  return (
    <Modal title={patient ? 'Editar cadastro' : 'Nova criança'} onClose={onClose} size="lg" footer={<>
      <button className="btn ghost" onClick={onClose}>Cancelar</button>
      <button className="btn primary" onClick={save} disabled={busy}>{busy ? 'Salvando…' : 'Salvar'}</button>
    </>}>
      <form onSubmit={save} className="stack">
        {err && <div className="banner err" role="alert" ref={(el) => el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })}>{err}</div>}
        <div className="grid2">
          <Field label="Nome completo"><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} autoFocus /></Field>
          <Field label="Identificação (opcional)" hint="Código interno, iniciais ou número de prontuário."><input className="input" value={f.identifier} onChange={(e) => set('identifier', e.target.value)} /></Field>
          <Field label="Data de nascimento" hint={age ? `Idade atual: ${age.text}` : 'A idade é calculada automaticamente.'}><input className="input" type="date" value={f.birthDate || ''} onChange={(e) => set('birthDate', e.target.value)} /></Field>
          <Field label="Sexo"><select className="select" value={f.sex} onChange={(e) => set('sex', e.target.value)}><option value="">Não informado</option><option>Feminino</option><option>Masculino</option></select></Field>
        </div>
        <div className="stack tight">
          <span className="label">Responsáveis</span>
          {f.guardians.map((g, i) => (
            <div key={i} className="row nowrap" style={{ alignItems: 'flex-end' }}>
              <div className="grid3" style={{ flex: 1 }}>
                <input className="input" placeholder="Nome" value={g.name} onChange={(e) => setG(i, 'name', e.target.value)} aria-label="Nome do responsável" />
                <select className="select" value={g.relation} onChange={(e) => setG(i, 'relation', e.target.value)} aria-label="Relação">
                  {['mãe', 'pai', 'avó', 'avô', 'tia', 'tio', 'madrasta', 'padrasto', 'responsável legal', 'outro'].map((r) => <option key={r}>{r}</option>)}
                </select>
                <input className="input" placeholder="Telefone" value={g.phone} onChange={(e) => setG(i, 'phone', e.target.value)} aria-label="Telefone" />
              </div>
              <button type="button" className="icon-btn" onClick={() => set('guardians', f.guardians.filter((_, j) => j !== i))} aria-label="Remover responsável"><Trash2 size={18} /></button>
            </div>
          ))}
          {f.guardians.length < 6 && <button type="button" className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => set('guardians', [...f.guardians, { name: '', relation: 'pai', phone: '', email: '' }])}><Plus size={16} />Adicionar responsável</button>}
        </div>
        <div className="grid2">
          <Field label="Diagnóstico informado" hint="Somente se houver; registre como consta no laudo."><input className="input" value={f.diagnosis} onChange={(e) => set('diagnosis', e.target.value)} /></Field>
          <Field label="Fonte do diagnóstico"><input className="input" placeholder="Ex.: laudo neuropediátrico de 03/2025" value={f.diagnosisSource} onChange={(e) => set('diagnosisSource', e.target.value)} /></Field>
          <Field label="Escola / série"><input className="input" value={f.school} onChange={(e) => set('school', e.target.value)} /></Field>
          <Field label="Terapeuta responsável"><input className="input" value={f.therapist} onChange={(e) => set('therapist', e.target.value)} /></Field>
          <Field label="Início do acompanhamento"><input className="input" type="date" value={f.startDate || ''} onChange={(e) => set('startDate', e.target.value)} /></Field>
          <Field label="Frequência dos atendimentos"><input className="input" placeholder="Ex.: 2x por semana, 50 min" value={f.frequency} onChange={(e) => set('frequency', e.target.value)} /></Field>
          <Field label="Próxima reavaliação" hint="Se vazio, é calculada a partir da última avaliação aprovada."><input className="input" type="date" value={f.nextReassessment || ''} onChange={(e) => set('nextReassessment', e.target.value)} /></Field>
        </div>
        <div className="stack tight">
          <span className="label">Agenda de atendimentos</span>
          <span className="hint">Dias e horários fixos. A assistente usa para lembrar de registrar a evolução das sessões.</span>
          {(f.schedule || []).map((sl, i) => (
            <div key={i} className="row nowrap">
              <select className="select" style={{ maxWidth: 170 }} value={sl.weekday} onChange={(e) => set('schedule', f.schedule.map((x, j) => (j === i ? { ...x, weekday: Number(e.target.value) } : x)))} aria-label="Dia da semana">
                {['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'].map((d, k) => <option key={k} value={k}>{d}</option>)}
              </select>
              <input className="input" type="time" style={{ maxWidth: 130 }} value={sl.time} onChange={(e) => set('schedule', f.schedule.map((x, j) => (j === i ? { ...x, time: e.target.value } : x)))} aria-label="Horário" />
              <button type="button" className="icon-btn" onClick={() => set('schedule', f.schedule.filter((_, j) => j !== i))} aria-label="Remover horário"><Trash2 size={17} /></button>
            </div>
          ))}
          {(f.schedule || []).length < 14 && <button type="button" className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => set('schedule', [...(f.schedule || []), { weekday: 1, time: '14:00' }])}><Plus size={16} />Adicionar dia e horário</button>}
        </div>
        <Field label="Informações complementares"><AutoTextarea value={f.notes} onChange={(v) => set('notes', v)} minRows={2} /></Field>
        <div className="card flat" style={{ background: 'var(--panel-2)' }}>
          <label className="check"><input type="checkbox" checked={!!f.consentAi?.granted} onChange={(e) => set('consentAi', { ...f.consentAi, granted: e.target.checked, date: e.target.checked && !f.consentAi?.date ? new Date().toLocaleDateString('sv-SE') : f.consentAi?.date })} />
            <span><b>Consentimento do responsável para uso de IA registrado</b><br /><small>Antes do envio, o nome da criança é substituído por um marcador e a data de nascimento não é enviada. Você pode exigir este consentimento em Configurações › IA e privacidade.</small></span></label>
          {f.consentAi?.granted && <div className="grid2 mt"><Field label="Data do consentimento"><input className="input" type="date" value={f.consentAi.date || ''} onChange={(e) => set('consentAi', { ...f.consentAi, date: e.target.value })} /></Field><Field label="Observação"><input className="input" value={f.consentAi.notes || ''} onChange={(e) => set('consentAi', { ...f.consentAi, notes: e.target.value })} placeholder="Ex.: termo assinado pela mãe" /></Field></div>}
        </div>
        <button type="submit" className="sr" tabIndex={-1} aria-hidden="true">Salvar</button>
      </form>
    </Modal>
  );
}

export const patientLabel = (p) => p?.name || p?.identifier || 'Criança';
export { fmtDate };
