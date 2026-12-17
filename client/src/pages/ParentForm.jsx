// Página dos responsáveis (sem login, acesso pelo link individual). Simples, acolhedora e pensada para o celular.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, ClipboardList, Heart, Lock, MessageCircle, Send, CloudOff, Loader2, CheckCircle2, AlertCircle, ArrowLeft } from 'lucide-react';

const token = () => decodeURIComponent(location.pathname.split('/')[2] || '');
async function call(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`/api/public/f/${encodeURIComponent(token())}${path}`, { method, headers: { 'X-Requested-With': 'to-app', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, credentials: 'omit' });
  } catch { const e = new Error('Sem conexão com a internet. Suas respostas ficam guardadas neste aparelho e serão enviadas quando a conexão voltar.'); e.offline = true; throw e; }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || `Erro ${res.status}`); e.status = res.status; throw e; }
  return data;
}

const empty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
const answerable = (b) => b.type === 'pergunta' && b.answer_type !== 'nenhum';
const localKey = (fid) => `to-form:${token().slice(0, 12)}:${fid}`;

export default function ParentForm() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [open, setOpen] = useState(null);
  const load = useCallback(() => call('').then((d) => { setData(d); setErr(null); }).catch(setErr), []);
  useEffect(() => { load(); document.title = 'Questionários'; }, [load]);
  const school = data?.recipient === 'escola';
  if (err) return <Frame><div className="pf-card pf-center"><AlertCircle size={40} className="pf-err-ic" /><h1>Não foi possível abrir</h1><p>{err.message}</p></div></Frame>;
  if (!data) return <Frame><div className="pf-card pf-center"><Loader2 className="pf-spin" size={32} /><p>Carregando…</p></div></Frame>;
  if (!data.consent) return <Frame school={school}><Welcome d={data} onDone={load} /></Frame>;
  const form = open && data.forms.find((f) => f.id === open);
  if (form) return <Frame school={school}><FormView key={form.id} d={data} form={form} onBack={() => { setOpen(null); load(); }} /></Frame>;
  return <Frame school={school}><Overview d={data} onOpen={(id) => setOpen(id)} onReload={load} /></Frame>;
}

function Frame({ children, school }) {
  return (
    <div className="pf">
      <header className="pf-top"><span className="pf-logo"><Heart size={16} /></span><span>{school ? 'Questionário para a escola' : 'Questionários para a família'}</span><span className="pf-lock"><Lock size={13} />Conexão segura</span></header>
      <main className="pf-main">{children}</main>
    </div>
  );
}

function Welcome({ d, onDone }) {
  const school = d.recipient === 'escola';
  const [name, setName] = useState(d.respondent?.name || '');
  const [relation, setRelation] = useState(d.respondent?.relation || '');
  const rels = school ? ['Professor(a)', 'Professor(a) auxiliar', 'Coordenador(a)', 'Outro'] : ['Mãe', 'Pai', 'Avó', 'Avô', 'Responsável legal', 'Outro'];
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const total = d.forms.reduce((a, f) => a + f.blocks.filter(answerable).length, 0);
  const go = async () => {
    setBusy(true); setMsg('');
    try { await call('/consent', { method: 'POST', body: { accepted: true, name, relation } }); onDone(); } catch (e) { setMsg(e.message); setBusy(false); }
  };
  return (
    <div className="pf-card stack">
      <div className="pf-hello">
        <h1>Olá! 👋</h1>
        <p>{d.therapist ? <><b>{d.therapist}</b>, terapeuta ocupacional de <b>{d.child}</b>, enviou</> : <>Você recebeu</>} {d.forms.length === 1 ? 'um questionário' : `${d.forms.length} questionários`} para conhecer melhor o dia a dia {school ? 'do(a) estudante na escola' : 'da criança'}.</p>
      </div>
      {d.message && <div className="pf-note"><MessageCircle size={18} /><span>{d.message}</span></div>}
      <ul className="pf-facts">
        <li><ClipboardList size={18} />{total} perguntas no total{d.forms.length > 1 ? `, em ${d.forms.length} questionários` : ''}.</li>
        <li><Check size={18} />Suas respostas são salvas automaticamente. Você pode parar e continuar depois pelo mesmo link.</li>
        <li><Check size={18} />Na maioria das perguntas é só tocar em uma opção — a próxima pergunta aparece sozinha.</li>
        <li><Check size={18} />Não há respostas certas ou erradas: responda pensando no que acontece normalmente.</li>
      </ul>
      <details className="pf-purpose"><summary>Como suas informações serão usadas</summary><p>{d.purpose}</p></details>
      <label className="pf-field"><span>Seu nome</span><input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></label>
      <label className="pf-field"><span>{school ? 'Sua função na escola' : 'Relação com a criança'}</span>
        <select value={relation} onChange={(e) => setRelation(e.target.value)}><option value="">Selecione</option>{[...rels, ...(relation && !rels.includes(relation) ? [relation] : [])].map((x) => <option key={x}>{x}</option>)}</select>
      </label>
      <label className="pf-check"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} /><span>Li e concordo com o uso das informações descrito acima.</span></label>
      {msg && <p className="pf-msg">{msg}</p>}
      <button className="pf-btn primary big" disabled={!ok || name.trim().length < 2 || busy} onClick={go}>{busy ? <Loader2 className="pf-spin" size={18} /> : null}Começar</button>
    </div>
  );
}

function progress(f) {
  const qs = f.blocks.filter(answerable);
  const done = qs.filter((b) => !empty(f.answers[b.id])).length;
  return { done, total: qs.length, pct: qs.length ? Math.round((done / qs.length) * 100) : 100 };
}

function Overview({ d, onOpen, onReload }) {
  const all = d.forms.every((f) => f.status === 'concluido');
  const pending = d.forms.flatMap((f) => f.clarifications.filter((c) => !c.answer).map((c) => ({ ...c, form: f })));
  return (
    <div className="stack">
      {all && !pending.length && <div className="pf-card pf-center"><CheckCircle2 size={44} className="pf-ok-ic" /><h1>Tudo enviado. Obrigado!</h1><p>A terapeuta já recebeu as respostas{d.child ? ` sobre ${d.child}` : ''}. Se ela precisar de algum esclarecimento, você verá aqui pelo mesmo link.</p></div>}
      {pending.map((c) => <Clarification key={c.id} c={c} onDone={onReload} />)}
      <div className="pf-card stack">
        <h2>{all ? 'Questionários enviados' : 'Seus questionários'}</h2>
        {d.forms.map((f) => {
          const p = progress(f);
          return (
            <button key={f.id} className="pf-form" onClick={() => onOpen(f.id)}>
              <div className="pf-form-main">
                <b>{f.name}</b>
                <small>{f.status === 'concluido' ? 'Enviado ✓' : f.status === 'reaberto' ? 'A terapeuta pediu revisão' : p.done ? `${p.done} de ${p.total} respondidas` : `${p.total} perguntas`}</small>
                <div className="pf-bar"><i style={{ width: `${p.pct}%` }} /></div>
              </div>
              <ChevronRight size={20} />
            </button>
          );
        })}
      </div>
      <p className="pf-foot">Link pessoal e intransferível · válido até {new Date(d.expires_at).toLocaleDateString('pt-BR')}</p>
    </div>
  );
}

function Clarification({ c, onDone }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  return (
    <div className="pf-card stack pf-clar">
      <div className="pf-note"><MessageCircle size={18} /><span><b>A terapeuta tem uma pergunta</b> sobre “{c.form.name}”:<br />{c.question}</span></div>
      <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Escreva sua resposta" />
      {msg && <p className="pf-msg">{msg}</p>}
      <button className="pf-btn primary" disabled={!text.trim() || busy} onClick={async () => { setBusy(true); try { await call(`/forms/${c.form.id}/clarifications/${c.id}`, { method: 'POST', body: { answer: text } }); onDone(); } catch (e) { setMsg(e.message); setBusy(false); } }}><Send size={16} />Enviar resposta</button>
    </div>
  );
}

// Divide o questionário em etapas pelas seções do documento original (mantendo a ordem exata).
function makeSteps(blocks) {
  const steps = [];
  let cur = null;
  for (const b of blocks) {
    if (b.type === 'secao' || !cur) { cur = { title: b.type === 'secao' ? b.text : '', blocks: [] }; steps.push(cur); if (b.type === 'secao') continue; }
    cur.blocks.push(b);
  }
  // Etapas muito longas são divididas (sem mudar a ordem) para não cansar no celular.
  const out = [];
  for (const s of steps) {
    const qs = s.blocks.filter(answerable).length;
    if (qs <= 18) { if (s.blocks.length || s.title) out.push(s); continue; }
    let part = { title: s.title, blocks: [] };
    let n = 0;
    let lead = [];
    for (const b of s.blocks) {
      if (!answerable(b)) { lead.push(b); part.blocks.push(b); continue; }
      if (n >= 15) { out.push(part); part = { title: s.title, cont: true, blocks: [...lead.filter((x) => x.type === 'instrucao').slice(-1).map((x) => ({ ...x, repeat: true }))] }; n = 0; }
      part.blocks.push(b); n++;
    }
    if (part.blocks.length) out.push(part);
  }
  return out.filter((s) => s.blocks.length || s.title);
}

function FormView({ d, form, onBack }) {
  const steps = useMemo(() => makeSteps(form.blocks), [form.blocks]);
  const [answers, setAnswers] = useState(() => {
    try { const loc = JSON.parse(localStorage.getItem(localKey(form.id)) || 'null'); if (loc?.pending) return { ...form.answers, ...loc.pending }; } catch { /* ignore */ }
    return form.answers;
  });
  const [step, setStep] = useState(0);
  const [review, setReview] = useState(false);
  const [save, setSave] = useState({ state: 'idle' });
  const [sent, setSent] = useState(form.status === 'concluido');
  const [msg, setMsg] = useState('');
  const pending = useRef({});
  const timer = useRef(null);
  const readOnly = sent;
  const top = useRef(null);

  const flush = useCallback(async () => {
    const batch = pending.current;
    if (!Object.keys(batch).length) return;
    pending.current = {};
    setSave({ state: 'saving' });
    try {
      await call(`/forms/${form.id}`, { method: 'PATCH', body: { answers: batch } });
      localStorage.removeItem(localKey(form.id));
      setSave({ state: 'saved', at: new Date() });
    } catch (e) {
      pending.current = { ...batch, ...pending.current };
      try { localStorage.setItem(localKey(form.id), JSON.stringify({ pending: pending.current })); } catch { /* ignore */ }
      setSave({ state: e.offline ? 'offline' : 'error', msg: e.message });
      if (e.offline) setTimeout(flush, 8000);
    }
  }, [form.id]);

  // Respostas recuperadas do aparelho (sem conexão antes) são reenviadas.
  useEffect(() => { try { const loc = JSON.parse(localStorage.getItem(localKey(form.id)) || 'null'); if (loc?.pending) { pending.current = loc.pending; flush(); } } catch { /* ignore */ } }, [form.id, flush]);
  useEffect(() => () => { clearTimeout(timer.current); flush(); }, [flush]);
  useEffect(() => { top.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [step, review]);

  const [flag, setFlag] = useState(false);
  const missingIn = (blocks) => blocks.filter((b) => answerable(b) && b.required && empty(answers[b.id]));
  const goTo = (b) => setTimeout(() => document.getElementById(`q-${b.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
  const next = () => {
    const miss = missingIn(steps[step].blocks);
    if (miss.length) { setFlag(true); setMsg(`Falta${miss.length > 1 ? 'm' : ''} ${miss.length} resposta${miss.length > 1 ? 's' : ''} nesta etapa (destacada${miss.length > 1 ? 's' : ''} em laranja).`); goTo(miss[0]); return; }
    setFlag(false); setMsg('');
    if (step < steps.length - 1) setStep(step + 1); else setReview(true);
  };
  // Ao escolher uma opção, a tela desce sozinha para a próxima pergunta ainda sem resposta.
  const advance = (b) => {
    const blocks = steps[step]?.blocks || [];
    const i = blocks.findIndex((x) => x.id === b.id);
    const nxt = blocks.slice(i + 1).find((x) => answerable(x) && empty(answers[x.id]) && x.id !== b.id);
    if (nxt) goTo(nxt);
    else setTimeout(() => document.querySelector('.pf-nav')?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 60);
  };

  const set = (id, v) => {
    if (readOnly) return;
    setAnswers((a) => ({ ...a, [id]: v }));
    pending.current[id] = v === '' ? null : v;
    try { localStorage.setItem(localKey(form.id), JSON.stringify({ pending: pending.current })); } catch { /* ignore */ }
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 700);
  };

  const qs = form.blocks.filter(answerable);
  const done = qs.filter((b) => !empty(answers[b.id])).length;
  const pct = qs.length ? Math.round((done / qs.length) * 100) : 100;
  const submit = async () => {
    setMsg('');
    const miss = missingIn(form.blocks);
    if (miss.length) { const i = steps.findIndex((st) => st.blocks.some((b) => b.id === miss[0].id)); setReview(false); setStep(i); setFlag(true); setMsg(`Faltam ${miss.length} resposta(s) obrigatória(s). Levamos você até a primeira.`); goTo(miss[0]); return; }
    clearTimeout(timer.current);
    await flush();
    if (Object.keys(pending.current).length) { setMsg('Ainda não conseguimos salvar tudo. Verifique a conexão e tente de novo.'); return; }
    try { await call(`/forms/${form.id}/submit`, { method: 'POST' }); setSent(true); localStorage.removeItem(localKey(form.id)); } catch (e) { setMsg(e.message); }
  };

  if (sent && !review) return (
    <div className="pf-card pf-center stack" ref={top}>
      <CheckCircle2 size={48} className="pf-ok-ic" />
      <h1>Questionário enviado!</h1>
      <p>Obrigado por responder “{form.name}”. A terapeuta já pode ver suas respostas.</p>
      <div className="pf-row"><button className="pf-btn" onClick={() => setReview(true)}>Ver minhas respostas</button><button className="pf-btn primary" onClick={onBack}>Voltar aos questionários</button></div>
    </div>
  );

  const s = steps[step];
  return (
    <div className="stack" ref={top}>
      <div className="pf-head">
        <button className="pf-link" onClick={onBack}><ArrowLeft size={16} />Questionários</button>
        <SaveState s={save} />
      </div>
      <div className="pf-card pf-sticky">
        <div className="pf-title"><b>{form.name}</b><small>{review ? 'Revisão final' : `Etapa ${step + 1} de ${steps.length}`} · {done}/{qs.length} respondidas</small></div>
        <div className="pf-bar big"><i style={{ width: `${pct}%` }} /></div>
      </div>
      {form.reopenMessage && <div className="pf-note"><MessageCircle size={18} /><span><b>Mensagem da terapeuta:</b> {form.reopenMessage}</span></div>}
      {review ? (
        <Review form={form} steps={steps} answers={answers} onEdit={(i) => { setReview(false); setStep(i); }} readOnly={readOnly} />
      ) : (
        <div className="pf-card stack">
          {s?.title && <h2 className="pf-sec">{s.title}{s.cont ? ' (continuação)' : ''}</h2>}
          {s?.blocks.map((b) => <Block key={b.id + (b.repeat ? 'r' : '')} b={b} value={answers[b.id]} flag={flag && b.required && empty(answers[b.id])} onChange={(v, pick) => { set(b.id, v); if (pick && !empty(v)) advance(b); }} readOnly={readOnly} />)}
        </div>
      )}
      {msg && <p className="pf-msg">{msg}</p>}
      <div className="pf-nav">
        {review ? <>
          <button className="pf-btn" onClick={() => setReview(false)}><ChevronLeft size={18} />Voltar</button>
          {!readOnly && <button className="pf-btn primary big" onClick={submit}><Send size={18} />Enviar respostas</button>}
          {readOnly && <button className="pf-btn primary" onClick={onBack}>Concluir</button>}
        </> : <>
          <button className="pf-btn" disabled={step === 0} onClick={() => { setMsg(''); setFlag(false); setStep(step - 1); }}><ChevronLeft size={18} />Anterior</button>
          {step < steps.length - 1 ? <button className="pf-btn primary" onClick={next}>Próximo<ChevronRight size={18} /></button>
            : <button className="pf-btn primary" onClick={next}>Revisar e enviar<ChevronRight size={18} /></button>}
        </>}
      </div>
    </div>
  );
}

function SaveState({ s }) {
  if (s.state === 'saving') return <span className="pf-save"><Loader2 className="pf-spin" size={14} />Salvando…</span>;
  if (s.state === 'saved') return <span className="pf-save ok"><Check size={14} />Salvo</span>;
  if (s.state === 'offline') return <span className="pf-save warn"><CloudOff size={14} />Sem conexão — guardado no aparelho</span>;
  if (s.state === 'error') return <span className="pf-save warn" title={s.msg}><AlertCircle size={14} />Não salvou: {s.msg}</span>;
  return <span className="pf-save">Salvamento automático</span>;
}

function Block({ b, value, onChange, readOnly, flag }) {
  if (b.type === 'subtitulo') return <h3 className="pf-sub">{b.text}</h3>;
  if (b.type === 'instrucao' || b.type === 'observacao') return <div className={`pf-instr ${b.type}`}>{b.text}</div>;
  if (b.type !== 'pergunta') return null;
  const id = `q-${b.id}`;
  if (b.answer_type === 'nenhum') return <div className="pf-instr">{b.number ? `${b.number}. ` : ''}{b.text}</div>;
  return (
    <fieldset className={`pf-q ${empty(value) ? '' : 'answered'} ${flag ? 'missing' : ''}`} id={id}>
      <legend>{b.number && <span className="pf-num">{b.number}</span>}<span className="pf-qt">{b.text}</span>{b.required && <em className="pf-req">obrigatória</em>}</legend>
      <Input b={b} value={value} onChange={onChange} readOnly={readOnly} />
    </fieldset>
  );
}

function Input({ b, value, onChange, readOnly }) {
  const t = b.answer_type;
  if (b.options?.length && ['escolha_unica', 'escala', 'sim_nao'].includes(t)) {
    const scale = b.options.length >= 3 && b.options.every((o) => (o.label || o.value).length <= 22);
    const inline = !scale && b.options.length <= 6 && b.options.every((o) => (o.label || o.value).length <= 16);
    return (
      <div className={`pf-opts ${scale ? `scale n${b.options.length}` : inline ? 'inline' : ''}`} role="radiogroup">
        {b.options.map((o) => {
          const on = String(value ?? '') === o.value;
          const label = o.label || o.value;
          return (
            <button type="button" key={o.value} role="radio" aria-checked={on} disabled={readOnly} className={`pf-opt ${on ? 'on' : ''}`} onClick={() => onChange(on ? null : o.value, !on)}>
              <span className="pf-dot" /><span>{label}{HELP[label.trim().toUpperCase()] && <small className="pf-help">{HELP[label.trim().toUpperCase()]}</small>}</span>
            </button>
          );
        })}
      </div>
    );
  }
  if (t === 'multipla_escolha' && b.options?.length) {
    const arr = Array.isArray(value) ? value : [];
    return (
      <div className="pf-opts">
        {b.options.map((o) => {
          const on = arr.includes(o.value);
          return <button type="button" key={o.value} role="checkbox" aria-checked={on} disabled={readOnly} className={`pf-opt sq ${on ? 'on' : ''}`} onClick={() => onChange(on ? arr.filter((x) => x !== o.value) : [...arr, o.value], false)}><span className="pf-dot" /><span>{o.label || o.value}</span></button>;
        })}
      </div>
    );
  }
  if (t === 'sim_nao') {
    return <div className="pf-opts inline">{[[true, 'Sim'], [false, 'Não']].map(([v, l]) => <button type="button" key={l} role="radio" aria-checked={value === v} disabled={readOnly} className={`pf-opt ${value === v ? 'on' : ''}`} onClick={() => onChange(value === v ? null : v, value !== v)}><span className="pf-dot" /><span>{l}</span></button>)}</div>;
  }
  if (t === 'data') return <input type="date" className="pf-in" value={value || ''} disabled={readOnly} onChange={(e) => onChange(e.target.value)} />;
  if (t === 'numero') return <input className="pf-in short" inputMode="decimal" value={value || ''} disabled={readOnly} onChange={(e) => onChange(e.target.value)} />;
  if (t === 'texto_longo') return <textarea className="pf-in" rows={3} value={value || ''} disabled={readOnly} onChange={(e) => onChange(e.target.value)} />;
  return <input className="pf-in" value={value || ''} disabled={readOnly} onChange={(e) => onChange(e.target.value)} />;
}

// Abreviações do documento original explicadas para quem responde (o texto do documento não muda).
const HELP = { 'C/DIF.': 'com dificuldade', 'C/ DIF.': 'com dificuldade', 'C/DIF': 'com dificuldade' };

function show(b, v) {
  if (empty(v)) return null;
  if (b.answer_type === 'data') return String(v).split('-').reverse().join('/');
  if (Array.isArray(v)) return v.map((x) => b.options.find((o) => o.value === x)?.label || x).join('; ');
  if (typeof v === 'boolean') return v ? 'Sim' : 'Não';
  const o = b.options?.find((x) => x.value === String(v));
  return o ? (o.label || o.value) : String(v);
}

function Review({ form, steps, answers, onEdit, readOnly }) {
  const missing = form.blocks.filter((b) => answerable(b) && empty(answers[b.id])).length;
  const req = form.blocks.filter((b) => answerable(b) && b.required && empty(answers[b.id])).length;
  return (
    <div className="pf-card stack">
      {!readOnly && (req ? <div className="pf-note warn"><AlertCircle size={18} /><span>{req} pergunta(s) obrigatória(s) sem resposta — toque em “Editar” na etapa marcada para responder.</span></div>
        : missing ? <div className="pf-note warn"><AlertCircle size={18} /><span>{missing} pergunta(s) opcional(is) sem resposta. Você pode voltar e responder, ou enviar assim mesmo se não souber.</span></div>
        : <div className="pf-note ok"><CheckCircle2 size={18} /><span>Todas as perguntas foram respondidas. Confira e envie.</span></div>)}
      {steps.map((s, i) => (
        <div key={i} className="pf-rev">
          <div className="pf-rev-head"><b>{s.title || `Etapa ${i + 1}`}{s.cont ? ' (continuação)' : ''}</b>{!readOnly && <button className="pf-link" onClick={() => onEdit(i)}>Editar</button>}</div>
          {s.blocks.filter(answerable).map((b) => (
            <div key={b.id} className={`pf-rev-q ${empty(answers[b.id]) ? 'miss' : ''}`}><span>{b.number ? `${b.number}. ` : ''}{b.text}</span><b>{show(b, answers[b.id]) ?? 'Sem resposta'}</b></div>
          ))}
        </div>
      ))}
    </div>
  );
}
