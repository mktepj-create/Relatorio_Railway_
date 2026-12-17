import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, History, Plus, Trash2, Wand2, Check } from 'lucide-react';
import { STEPS, SOURCES, INSTRUMENT_PRESETS, groupState, fieldVisible, stepProgress, isEmpty } from '@shared/schema.js';
import { get, post, fmtDate } from '../api.js';
import { AutoTextarea, Chips, Field, useAction, Spinner } from '../ui.jsx';

const sourceLabels = Object.fromEntries(SOURCES.map((s) => [s.v, s.l]));

export default function AssessmentForm({ rep, values, update, locked, step, setStep, onFinish }) {
  const steps = rep.steps || [];
  const cur = STEPS[steps[step]] ? steps[step] : steps[0];
  const def = STEPS[cur];
  const progress = useMemo(() => Object.fromEntries(steps.map((s) => [s, stepProgress(s, values)])), [steps, values]);
  useEffect(() => { window.scrollTo({ top: 0, behavior: 'smooth' }); }, [step]);
  return (
    <div>
      <div className="stepper" role="tablist" aria-label="Etapas do preenchimento">
        {steps.map((s, i) => (
          <button key={s} role="tab" aria-selected={i === step} className={`step ${i === step ? 'on' : ''}`} onClick={() => setStep(i)}>
            <span className="n">Etapa {i + 1} · {progress[s].pct}%</span>
            <b>{STEPS[s].short}</b>
            <div className="progress"><i style={{ width: `${progress[s].pct}%` }} /></div>
          </button>
        ))}
      </div>
      <div className="row between" style={{ marginBottom: 12 }}>
        <h2>{def.label}</h2>
        <small>{progress[cur].total ? `${progress[cur].done} de ${progress[cur].total} campos principais preenchidos` : ''}</small>
      </div>
      {cur === 'sensorial' && <div className="banner" style={{ marginBottom: 12 }}>Registre a situação de cada sistema. "Não avaliado" fica explícito no relatório — nunca é tratado como ausência de alterações.</div>}
      <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
        {def.groups.map((g, gi) => <Group key={g.key} group={g} values={values} update={update} rep={rep} single={def.groups.length === 1} defaultOpen={gi === 0} locked={locked} />)}
      </fieldset>
      <div className="row between mt" style={{ marginTop: 20 }}>
        <button className="btn" disabled={step === 0} onClick={() => setStep(step - 1)}><ChevronLeft size={18} />Etapa anterior</button>
        {step < steps.length - 1
          ? <button className="btn primary" onClick={() => setStep(step + 1)}>Próxima etapa<ChevronRight size={18} /></button>
          : <button className="btn primary" onClick={onFinish}>Ir para a análise clínica<ChevronRight size={18} /></button>}
      </div>
    </div>
  );
}

function Group({ group, values, update, rep, single, defaultOpen, locked }) {
  const st = groupState(group, values);
  const hasData = group.fields.some((f) => !isEmpty(values[f.key]));
  const [open, setOpen] = useState(single || defaultOpen || hasData);
  const statusVal = group.statusKey ? values[group.statusKey] : null;
  const body = (
    <div className={single ? 'stack' : 'group-body'}>
      {group.hint && <p className="hint">{group.hint}</p>}
      {group.fields.filter((f) => fieldVisible(f, group, values)).map((f) => (
        <FieldRenderer key={f.key} f={f} value={values[f.key]} onChange={(v) => update({ [f.key]: v })} rep={rep} values={values} update={update} locked={locked} />
      ))}
    </div>
  );
  if (single) return <div className="card">{body}</div>;
  return (
    <section className="group">
      <button type="button" className="group-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`dot ${st}`} aria-hidden />
        <h3>{group.label}</h3>
        {statusVal && <span className="badge hide-mobile">{statusVal}</span>}
        <ChevronDown size={18} style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }} />
      </button>
      {open && body}
    </section>
  );
}

function RefNote({ f, rep, value, onChange }) {
  const ref = rep.reference?.values?.[f.key];
  if (!rep.reference || isEmpty(ref) || ['instruments', 'attendances', 'goals', 'date'].includes(f.type)) return null;
  const shown = f.type === 'sources' ? ref.map((s) => sourceLabels[s] || s).join(', ') : Array.isArray(ref) ? ref.join('; ') : String(ref);
  const same = JSON.stringify(ref) === JSON.stringify(value);
  const use = () => {
    if (Array.isArray(ref)) onChange([...new Set([...(Array.isArray(value) ? value : []), ...ref])]);
    else if (f.type === 'text' && value) onChange(`${value}\n${ref}`);
    else onChange(ref);
  };
  return (
    <div className="ref">
      <History size={15} style={{ flex: 'none', marginTop: 2 }} />
      <span style={{ flex: 1 }}><b>Em {fmtDate(rep.reference.assessment_date)}:</b> {shown.length > 400 ? `${shown.slice(0, 400)}…` : shown}</span>
      {!same && <button type="button" className="btn ghost sm" onClick={use} title="Copia o registro anterior para este campo — revise antes de manter">Usar como ponto de partida</button>}
    </div>
  );
}

function FieldRenderer({ f, value, onChange, rep, values, update, locked }) {
  const ref = <RefNote f={f} rep={rep} value={value} onChange={onChange} />;
  switch (f.type) {
    case 'text':
      return (
        <div className="field">
          <span className="label">{f.label}</span>
          <AutoTextarea value={value} onChange={onChange} placeholder={f.placeholder} minRows={2} aria-label={f.label} />
          {f.rewrite && <TechnicalRewrite rep={rep} text={value} onAccept={(t) => update({ 'observacoes.tecnico': values['observacoes.tecnico'] ? `${values['observacoes.tecnico']}\n\n${t}` : t })} locked={locked} />}
          {ref}
        </div>
      );
    case 'line':
      return <Field label={f.label}><input className="input" value={value || ''} onChange={(e) => onChange(e.target.value)} />{ref}</Field>;
    case 'date':
      return (
        <Field label={f.label}>
          <input className="input" type="date" value={value || ''} onChange={(e) => onChange(e.target.value)} style={{ maxWidth: 220 }} aria-invalid={f.key === 'periodo.fim' && value && values['periodo.inicio'] && value < values['periodo.inicio'] ? true : undefined} />
          {f.key === 'periodo.fim' && value && values['periodo.inicio'] && value < values['periodo.inicio'] && <small style={{ color: 'var(--err)' }}>O fim do período está antes do início. Confira as datas.</small>}
        </Field>
      );
    case 'select':
      return <div className="field"><span className="label">{f.label}</span><Chips options={f.options} value={value || ''} onChange={onChange} single />{ref}</div>;
    case 'chips':
      return <div className="field"><span className="label">{f.label}</span><Chips options={f.options} value={value || []} onChange={onChange} allowCustom={f.allowCustom} />{ref}</div>;
    case 'sources':
      return <div className="field"><span className="label">{f.label}</span><Chips options={SOURCES.map((s) => s.v)} labels={sourceLabels} value={value || []} onChange={onChange} /></div>;
    case 'checkbox':
      return <label className="check"><input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} /><span>{f.label}</span></label>;
    case 'instruments':
      return <Instruments value={value || []} onChange={onChange} />;
    case 'attendances':
      return <AttendancePicker rep={rep} values={values} value={value || []} onChange={onChange} />;
    case 'goals':
      return <GoalProgress value={value || []} onChange={onChange} />;
    default:
      return null;
  }
}

function Instruments({ value, onChange }) {
  const set = (i, k, v) => onChange(value.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  return (
    <div className="stack">
      {value.map((it, i) => (
        <div key={i} className="card flat stack" style={{ background: 'var(--panel-2)' }}>
          <div className="row between"><b>Instrumento {i + 1}</b><button type="button" className="icon-btn sm" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="Remover instrumento"><Trash2 size={16} /></button></div>
          <div className="grid3">
            <Field label="Instrumento"><input className="input" list="instr-presets" value={it.nome || ''} onChange={(e) => set(i, 'nome', e.target.value)} /></Field>
            <Field label="Data de aplicação"><input className="input" type="date" value={it.data || ''} onChange={(e) => set(i, 'data', e.target.value)} /></Field>
            <Field label="Respondente / aplicação"><input className="input" placeholder="Ex.: mãe; aplicação direta" value={it.respondente || ''} onChange={(e) => set(i, 'respondente', e.target.value)} /></Field>
          </div>
          <Field label="Resultados (exatamente como obtidos)" hint="Escores, classificações e quadrantes como constam na folha de resultados. A IA não calcula nem converte resultados.">
            <AutoTextarea value={it.resultados} onChange={(v) => set(i, 'resultados', v)} minRows={2} />
          </Field>
          <Field label="Sua interpretação (opcional)"><AutoTextarea value={it.interpretacao} onChange={(v) => set(i, 'interpretacao', v)} minRows={2} /></Field>
        </div>
      ))}
      <datalist id="instr-presets">{INSTRUMENT_PRESETS.map((p) => <option key={p} value={p} />)}</datalist>
      <button type="button" className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => onChange([...value, { nome: '', data: '', respondente: '', resultados: '', interpretacao: '' }])}><Plus size={16} />Adicionar instrumento</button>
    </div>
  );
}

function AttendancePicker({ rep, values, value, onChange }) {
  const [list, setList] = useState(null);
  const from = values['periodo.inicio'], to = values['periodo.fim'];
  useEffect(() => {
    const qs = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) });
    get(`/patients/${rep.patient_id}/attendances?${qs}`).then(setList).catch(() => setList([]));
  }, [from, to, rep.patient_id]);
  if (!list) return <Spinner label="Carregando atendimentos…" />;
  const all = !value.length;
  return (
    <div className="field">
      <span className="label">Registros de atendimento do período ({list.length})</span>
      <span className="hint">{all ? 'Todos os registros do período serão considerados. Desmarque para escolher apenas alguns.' : `${value.length} selecionado(s).`}</span>
      {list.length ? (
        <div className="stack tight">
          {list.map((a) => {
            const on = all || value.includes(a.id);
            return (
              <label key={a.id} className="check">
                <input type="checkbox" checked={on} onChange={() => {
                  const base = all ? list.map((x) => x.id) : value;
                  const next = on ? base.filter((x) => x !== a.id) : [...base, a.id];
                  onChange(next.length === list.length ? [] : next);
                }} />
                <span><b>{fmtDate(a.session_date)}</b> <small>{(a.observations || a.activities || '').slice(0, 160)}</small></span>
              </label>
            );
          })}
        </div>
      ) : <p className="muted">Nenhum atendimento registrado neste período. Registre-os no prontuário da criança.</p>}
    </div>
  );
}

const PROG = ['Não trabalhado no período', 'Sem progresso', 'Em progresso', 'Progresso significativo', 'Atingido'];
function GoalProgress({ value, onChange }) {
  if (!value.length) return <p className="muted">Não há objetivos ativos no plano terapêutico desta criança. Cadastre-os na aba "Plano terapêutico" do prontuário.</p>;
  return (
    <div className="stack">
      {value.map((g, i) => (
        <div key={g.goal_id || i} className="card flat stack tight" style={{ background: 'var(--panel-2)' }}>
          <div><span className="badge pri">{g.term} prazo</span> <b>{g.text}</b></div>
          <Chips options={PROG} value={g.status} single onChange={(v) => onChange(value.map((x, j) => (j === i ? { ...x, status: v } : x)))} />
          <AutoTextarea value={g.obs} onChange={(v) => onChange(value.map((x, j) => (j === i ? { ...x, obs: v } : x)))} minRows={1} placeholder="Evidências do andamento (opcional)" />
        </div>
      ))}
    </div>
  );
}

function TechnicalRewrite({ rep, text, onAccept, locked }) {
  const [busy, run] = useAction();
  const [out, setOut] = useState(null);
  if (locked) return null;
  return (
    <div className="stack tight">
      <button type="button" className="btn ai-soft sm" style={{ alignSelf: 'flex-start' }} disabled={!text?.trim() || !!busy}
        onClick={() => run('rw', async () => setOut(await post(`/reports/${rep.id}/rewrite`, { mode: 'technical', text })))}>
        {busy ? <Spinner /> : <Wand2 size={16} />}Transformar em texto técnico
      </button>
      {out && (
        <div className="proposal">
          <b>Proposta de redação técnica — revise antes de aceitar</b>
          <AutoTextarea value={out.text} onChange={(v) => setOut({ ...out, text: v })} minRows={3} />
          {out.notes?.length > 0 && <ul style={{ margin: 0, paddingLeft: 18 }}>{out.notes.map((n, i) => <li key={i}><small>{n}</small></li>)}</ul>}
          <div className="row"><button type="button" className="btn primary sm" onClick={() => { onAccept(out.text); setOut(null); }}><Check size={16} />Aceitar e salvar em "Versão técnica"</button><button type="button" className="btn ghost sm" onClick={() => setOut(null)}>Descartar</button></div>
        </div>
      )}
    </div>
  );
}
