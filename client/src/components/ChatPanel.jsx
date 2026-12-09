import { useEffect, useRef, useState } from 'react';
import { Send, Sparkles, X, Check, Pencil, Trash2 } from 'lucide-react';
import { get, post, del } from '../api.js';
import { SOURCES } from '@shared/schema.js';
import { AutoTextarea, Spinner, useToast, useConfirm } from '../ui.jsx';

const srcLabel = Object.fromEntries([...SOURCES.map((s) => [s.v, s.l]), ['nao_informado', 'fonte não informada']]);

export default function ChatPanel({ rep, open, onClose, onValues, locked }) {
  const [msgs, setMsgs] = useState(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const log = useRef(null);
  const toast = useToast();
  const confirm = useConfirm();
  useEffect(() => { get(`/reports/${rep.id}/chat`).then(setMsgs).catch(() => setMsgs([])); }, [rep.id]);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' }); }, [msgs, sending]);

  const send = async () => {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    setMsgs((m) => [...(m || []), { id: 'tmp', role: 'user', text: t }]);
    setText('');
    try {
      const r = await post(`/reports/${rep.id}/chat`, { message: t });
      setMsgs((m) => [...m.filter((x) => x.id !== 'tmp'), r.user, r.assistant]);
    } catch (e) {
      setMsgs((m) => m.filter((x) => x.id !== 'tmp'));
      setText(t);
      toast(e, 'err');
    } finally { setSending(false); }
  };

  const act = async (mid, p, action, edited) => {
    try {
      const r = await post(`/reports/${rep.id}/chat/${mid}/proposals/${p.id}`, { action, ...(edited != null ? { text: edited } : {}) });
      setMsgs((m) => m.map((x) => (x.id === mid ? { ...x, proposals: x.proposals.map((y) => (y.id === p.id ? r.proposal : y)) } : x)));
      if (r.values) onValues(r.values, r.missing);
      if (action === 'apply') toast(r.notes?.length ? r.notes.join(' ') : `Registrado em "${p.label}".`);
    } catch (e) { toast(e, 'err'); }
  };

  const clear = async () => {
    if (!(await confirm({ title: 'Limpar conversa', message: 'A conversa será apagada. Os registros já aplicados ao formulário continuam salvos.' }))) return;
    await del(`/reports/${rep.id}/chat`).catch((e) => toast(e, 'err'));
    setMsgs([]);
  };

  return (
    <aside className={`chat ${open ? 'open' : ''}`} aria-label="Conversa com a IA">
      <div className="chat-head">
        <Sparkles size={18} style={{ color: 'var(--ai)' }} />
        <b style={{ flex: 1 }}>Registrar conversando</b>
        {msgs?.length > 0 && <button className="icon-btn sm" onClick={clear} aria-label="Limpar conversa" title="Limpar conversa"><Trash2 size={16} /></button>}
        <button className="icon-btn sm only-mobile" onClick={onClose} aria-label="Fechar"><X size={18} /></button>
      </div>
      <div className="chat-log" ref={log}>
        {msgs === null ? <Spinner label="Carregando…" /> : !msgs.length ? (
          <div className="stack tight ink2" style={{ fontSize: 14 }}>
            <p>Descreva o que observou, do seu jeito. A IA identifica os domínios, propõe onde registrar e pergunta o que faltar.</p>
            <p className="muted">Exemplo: "Apresentou dificuldade no balanço, ficou insegura quando os pés saíam do chão e buscou muito empurrar e puxar."</p>
            <p className="muted">Nada é registrado sem você aplicar.</p>
          </div>
        ) : msgs.map((m) => (
          m.role === 'user' ? <div key={m.id} className="msg user">{m.text}</div> : (
            <div key={m.id} className="msg assistant">
              <div>{m.text}</div>
              {m.domains?.length > 0 && <div className="chips" style={{ marginTop: 8 }}>{m.domains.map((d) => <span key={d} className="badge">{d}</span>)}</div>}
              {m.proposals?.length > 0 && <div className="stack tight" style={{ marginTop: 10 }}>{m.proposals.map((p) => <Proposal key={p.id} p={p} locked={locked} onAct={(a, e) => act(m.id, p, a, e)} />)}</div>}
              {m.questions?.length > 0 && (
                <div style={{ marginTop: 10 }}><small><b>Para completar:</b></small>
                  <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{m.questions.map((q, i) => <li key={i}><button className="btn ghost sm" style={{ whiteSpace: 'normal', textAlign: 'left', padding: '2px 4px', minHeight: 0 }} onClick={() => setText(`${q}\nResposta: `)}>{q}</button></li>)}</ul>
                </div>
              )}
            </div>
          )
        ))}
        {sending && <div className="msg assistant"><Spinner label="Analisando…" /></div>}
      </div>
      <div className="chat-input">
        <AutoTextarea value={text} onChange={setText} minRows={1} placeholder={locked ? 'Relatório aprovado — reabra para editar' : 'Escreva uma observação…'} disabled={locked}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} aria-label="Mensagem para a IA" />
        <button className="btn ai" onClick={send} disabled={!text.trim() || sending || locked} aria-label="Enviar"><Send size={18} /></button>
      </div>
    </aside>
  );
}

function Proposal({ p, onAct, locked }) {
  const [edit, setEdit] = useState(false);
  const [txt, setTxt] = useState(p.text);
  const done = p.state !== 'pendente';
  return (
    <div className={`proposal ${done ? 'done' : ''}`}>
      <div className="row between"><b style={{ fontSize: 13 }}>{p.label}</b><small>{srcLabel[p.source] || ''}</small></div>
      {p.type === 'text' || p.type === 'line'
        ? (edit ? <AutoTextarea value={txt} onChange={setTxt} minRows={2} /> : <div style={{ fontFamily: 'Georgia, serif' }}>{p.mode === 'replace' ? '(substituir) ' : ''}{p.text}</div>)
        : <div className="chips">{p.options.map((o) => <span key={o} className="badge">{srcLabel[o] && p.type === 'sources' ? srcLabel[o] : o}</span>)}</div>}
      {p.rationale && <small className="muted">{p.rationale}</small>}
      {done ? <small><b>{p.state === 'aplicada' ? '✓ Registrado' : 'Descartado'}</b></small> : !locked && (
        <div className="row">
          <button className="btn primary sm" onClick={() => onAct('apply', edit ? txt : null)}><Check size={15} />Aplicar</button>
          {(p.type === 'text' || p.type === 'line') && !edit && <button className="btn ghost sm" onClick={() => setEdit(true)}><Pencil size={15} />Editar</button>}
          <button className="btn ghost sm" onClick={() => onAct('discard')}>Descartar</button>
        </div>
      )}
    </div>
  );
}
