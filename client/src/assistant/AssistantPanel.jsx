import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Mic, MicOff, Send, Square, Volume2, VolumeX, Radio, ThumbsUp, ThumbsDown, Check, X, ShieldAlert, Bell, Plus, Maximize2 } from 'lucide-react';
import { post } from '../api.js';
import { AutoTextarea, Modal, useToast } from '../ui.jsx';
import { useAssistant } from './AssistantContext.jsx';
import Orb from './Orb.jsx';

const STATE_TEXT = { idle: 'Pronta', listening: 'Ouvindo', thinking: 'Pensando', speaking: 'Falando', error: 'Algo deu errado' };

export function stateText(as) {
  if (as.status === 'thinking' && as.statusLabel) return `${as.statusLabel}…`;
  return STATE_TEXT[as.status] || '';
}

export default function AssistantPanel({ big = false, onExpand }) {
  const as = useAssistant();
  const [text, setText] = useState('');
  const log = useRef(null);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' }); }, [as.messages, as.streaming, as.cards, as.partial]);
  const pending = as.cards.filter((c) => c.status === 'pendente');
  const submit = () => { if (!text.trim()) return; as.send(text, { mode: 'texto' }); setText(''); };
  return (
    <div className={`ap ${big ? 'big' : ''}`}>
      <div className="ap-head">
        <Orb state={as.status} level={as.level} size={big ? 220 : 64} label={`${as.name}: ${stateText(as)}`} />
        <div className="ap-who">
          <b>{as.name}</b>
          <span className={`ap-state ${as.status}`} role="status" aria-live="polite">{stateText(as)}</span>
          {as.micOn && <span className="mic-live"><span className="rec-dot" />{as.continuous ? `Microfone ativo · diga "${as.name}"` : 'Microfone ativo'}</span>}
        </div>
        {!big && <div className="row nowrap">
          <button className="icon-btn sm" onClick={as.newConversation} title="Nova conversa" aria-label="Nova conversa"><Plus size={18} /></button>
          {onExpand && <button className="icon-btn sm" onClick={onExpand} title="Abrir a página da assistente" aria-label="Abrir a página da assistente"><Maximize2 size={17} /></button>}
        </div>}
      </div>

      <div className="ap-log" ref={log}>
        {!as.messages.length && !as.streaming && <Welcome />}
        {as.messages.map((m) => <Message key={m.id} m={m} />)}
        {as.streaming && <div className="msg assistant">{as.streaming}<span className="caret" /></div>}
        {as.status === 'thinking' && !as.streaming && <div className="msg assistant muted">{as.statusLabel ? `${as.statusLabel}…` : 'Pensando…'}</div>}
        {as.cards.filter((c) => c.status !== 'pendente').slice(-3).map((c) => <ActionCard key={c.id} card={c} />)}
        {pending.map((c) => <ActionCard key={c.id} card={c} />)}
        {as.partial && <div className="msg user partial">{as.partial}</div>}
      </div>

      <div className="ap-input">
        <AutoTextarea value={text} onChange={setText} minRows={1} placeholder={as.micOn ? 'Fale ou digite…' : `Peça algo à ${as.name}…`} aria-label="Mensagem para a assistente"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }} />
        {as.busy || as.status === 'speaking'
          ? <button className="btn" onClick={as.interrupt} aria-label="Parar" title="Parar (Esc)"><Square size={17} /></button>
          : <button className="btn ai" onClick={submit} disabled={!text.trim()} aria-label="Enviar"><Send size={17} /></button>}
      </div>
      <div className="ap-controls">
        <button className={`mic-btn ${as.micOn && !as.continuous ? 'on' : ''}`} onClick={() => (as.micOn && !as.continuous ? as.stopListening() : as.startListening({ continuous: false }))}
          aria-pressed={as.micOn && !as.continuous} title="Falar uma vez">
          {as.micOn && !as.continuous ? <MicOff size={19} /> : <Mic size={19} />}<span>{as.micOn && !as.continuous ? 'Parar' : 'Falar'}</span>
        </button>
        <button className={`chip ${as.continuous ? 'on' : ''}`} onClick={as.toggleContinuous} aria-pressed={as.continuous} title="Conversa contínua: a assistente fica ouvindo e responde quando chamada pelo nome">
          <Radio size={15} style={{ verticalAlign: '-3px' }} /> Conversa contínua
        </button>
        <button className="icon-btn sm" onClick={() => as.setSpeak(!as.speakOn)} aria-pressed={as.speakOn} title={as.speakOn ? 'Respostas faladas: ligadas' : 'Respostas faladas: desligadas'} aria-label="Respostas faladas">
          {as.speakOn ? <Volume2 size={18} /> : <VolumeX size={18} />}
        </button>
      </div>
    </div>
  );
}

function Welcome() {
  const as = useAssistant();
  const ex = ['O que temos para hoje?', 'Quais relatórios estão pendentes?', 'Quais crianças precisam de reavaliação?', 'Mostre minhas tarefas'];
  return (
    <div className="stack tight ink2" style={{ fontSize: 14 }}>
      <p>Posso consultar prontuários, preparar relatórios, registrar evoluções, organizar tarefas e lembretes. Registros oficiais e aprovações sempre passam pela sua confirmação.</p>
      <div className="chips">{ex.map((e) => <button key={e} className="chip" onClick={() => as.send(e)}>{e}</button>)}</div>
    </div>
  );
}

function Message({ m }) {
  const toast = useToast();
  const [fb, setFb] = useState(m.feedback?.rating || 0);
  const [ask, setAsk] = useState(false);
  const [comment, setComment] = useState('');
  if (m.role === 'user') return <div className="msg user">{m.text}</div>;
  if (m.role === 'system') return <div className={`ap-sys ${m.error ? 'err' : ''}`}>{m.text}</div>;
  const rate = async (rating, c) => {
    if (String(m.id).match(/^(tmp|err|int|ok)-/)) return;
    try { await post(`/assistant/messages/${m.id}/feedback`, { rating, ...(c ? { comment: c } : {}) }); setFb(rating); if (c) toast('Obrigada — vou considerar isso.'); }
    catch (e) { toast(e, 'err'); }
  };
  return (
    <div className="msg-wrap">
      <div className="msg assistant">{m.text}</div>
      <div className="msg-meta">
        {m.actions?.length > 0 && <span className="muted">{m.actions.map((a) => `${a.summary || a.tool} (${a.status})`).join(' · ')}</span>}
        <span className="spacer" />
        <button className={`icon-btn xs ${fb === 1 ? 'on' : ''}`} onClick={() => rate(1)} aria-label="Resposta útil" title="Útil"><ThumbsUp size={13} /></button>
        <button className={`icon-btn xs ${fb === -1 ? 'on' : ''}`} onClick={() => setAsk(true)} aria-label="Resposta a melhorar" title="Melhorar"><ThumbsDown size={13} /></button>
      </div>
      {ask && (
        <Modal title="O que posso melhorar?" onClose={() => setAsk(false)} footer={<><button className="btn ghost" onClick={() => setAsk(false)}>Cancelar</button><button className="btn primary" onClick={() => { rate(-1, comment); setAsk(false); }}>Enviar</button></>}>
          <p className="ink2">Comentários sobre forma, tom ou detalhamento viram propostas de preferência para você confirmar na página da assistente.</p>
          <AutoTextarea value={comment} onChange={setComment} minRows={3} placeholder="Ex.: seja mais breve nas respostas faladas" />
        </Modal>
      )}
    </div>
  );
}

export function ActionCard({ card }) {
  const as = useAssistant();
  const [vals, setVals] = useState(() => Object.fromEntries((card.fields || []).map((f) => [f.key, f.value])));
  const [busy, setBusy] = useState(false);
  const pending = card.status === 'pendente';
  const go = async (fn) => { setBusy(true); try { await fn(); } finally { setBusy(false); } };
  return (
    <div className={`acard ${card.status}`}>
      <div className="row nowrap" style={{ alignItems: 'flex-start' }}>
        <ShieldAlert size={18} style={{ color: pending ? 'var(--ai)' : 'var(--ink-3)', flex: 'none', marginTop: 2 }} />
        <div style={{ flex: 1 }}>
          <b>{card.summary}</b>
          <div className="muted" style={{ fontSize: 12.5 }}>{pending ? 'Precisa da sua confirmação — confira e ajuste se necessário. Você também pode responder "sim" ou "não".' : card.status === 'confirmada' ? `Confirmado. ${card.result || ''}` : card.status === 'cancelada' ? 'Cancelado.' : card.status}</div>
        </div>
      </div>
      {pending && card.fields?.length > 0 && (
        <div className="stack tight">
          {card.fields.map((f) => (
            <label key={f.key} className="field">
              <span className="label" style={{ fontSize: 13 }}>{f.label}</span>
              {f.readonly ? <div className="excerpt">{f.value}</div>
                : f.options ? <select className="select" value={vals[f.key]} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}>{f.options.map((o) => <option key={o}>{o}</option>)}</select>
                  : f.long ? <AutoTextarea value={vals[f.key]} onChange={(v) => setVals({ ...vals, [f.key]: v })} minRows={2} />
                    : <input className="input" type={f.type === 'date' ? 'date' : 'text'} value={vals[f.key] || ''} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} />}
              {f.hint && <span className="hint">{f.hint}</span>}
            </label>
          ))}
        </div>
      )}
      {card.error && <div className="banner err" style={{ fontSize: 13 }}>{card.error}</div>}
      {pending && (
        <div className="row">
          <button className="btn primary sm" disabled={busy} onClick={() => go(() => as.confirmCard(card, vals))}><Check size={15} />Confirmar</button>
          <button className="btn ghost sm" disabled={busy} onClick={() => go(() => as.cancelCard(card))}><X size={15} />Cancelar</button>
        </div>
      )}
    </div>
  );
}

export function NotificationBell() {
  const as = useAssistant();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const h = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  const n = as.notifications.length;
  return (
    <div className="bell" ref={ref}>
      <button className="icon-btn" onClick={() => setOpen(!open)} aria-label={`Atividades e notificações: ${n}`} aria-expanded={open}>
        <Bell size={20} />{n > 0 && <span className="bell-n">{n > 9 ? '9+' : n}</span>}
      </button>
      {open && (
        <div className="bell-pop" role="dialog" aria-label="Atividades">
          <div className="row between" style={{ padding: '10px 14px', borderBottom: '1px solid var(--line)' }}><b>Atividades</b><Link to="/assistente#tarefas" onClick={() => setOpen(false)} className="btn ghost sm">Tarefas</Link></div>
          {n ? as.notifications.slice(0, 12).map((it) => (
            <div key={it.key} className={`notif ${it.severity}`}>
              <button className="notif-main" onClick={() => { setOpen(false); as.runClientAction(it.action); }}>
                <b>{it.title}</b><small>{it.detail}</small>
              </button>
              <div className="row nowrap">
                <button className="btn ghost sm" onClick={() => as.dismissNotification(it.key, 24)} title="Lembrar amanhã">Adiar</button>
                <button className="icon-btn xs" onClick={() => as.dismissNotification(it.key)} aria-label="Dispensar" title="Dispensar"><X size={14} /></button>
              </div>
            </div>
          )) : <p className="muted" style={{ padding: 14 }}>Nada pendente. Bom trabalho.</p>}
        </div>
      )}
    </div>
  );
}

export function BriefingBar() {
  const as = useAssistant();
  if (!as.briefing) return null;
  return (
    <div className="briefing" role="status">
      <Orb state="idle" size={34} label={as.name} />
      <span style={{ flex: 1 }}><b>{as.name}:</b> {as.briefing.text}</span>
      <button className="btn sm" onClick={() => { as.setBriefing(null); as.send('O que temos para hoje?'); }}>Ver detalhes</button>
      <button className="icon-btn sm" onClick={() => as.setBriefing(null)} aria-label="Fechar"><X size={16} /></button>
    </div>
  );
}
