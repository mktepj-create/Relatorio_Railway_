import { Children, cloneElement, createContext, isValidElement, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { X, AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';

// ---------- notificações ----------
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((msg, kind = 'ok') => {
    const id = Math.random();
    setItems((x) => [...x, { id, msg: msg?.message || String(msg), kind }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), kind === 'err' ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.kind === 'err' ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
            <span>{t.msg}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------- modal ----------
export function Modal({ title, onClose, children, footer, size }) {
  const ref = useRef(null);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey);
    const prev = document.activeElement;
    ref.current?.querySelector('input, textarea, select, button.primary')?.focus();
    return () => { document.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }}>
      <div className={`modal ${size || ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Fechar"><X size={20} /></button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// Confirmação construída na página (o navegador pode bloquear confirm()).
const ConfirmCtx = createContext(null);
export const useConfirm = () => useContext(ConfirmCtx);
export function ConfirmProvider({ children }) {
  const [state, setState] = useState(null);
  const ask = useCallback((opts) => new Promise((resolve) => setState({ ...opts, resolve })), []);
  const close = (v) => { state?.resolve(v); setState(null); };
  const [typed, setTyped] = useState('');
  useEffect(() => setTyped(''), [state]);
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      {state && (
        <Modal title={state.title || 'Confirmar'} onClose={() => close(false)} footer={<>
          <button className="btn ghost" onClick={() => close(false)}>Cancelar</button>
          <button className={`btn ${state.danger ? 'danger solid' : 'primary'}`} disabled={state.typeToConfirm && typed.trim().toLowerCase() !== state.typeToConfirm.trim().toLowerCase()}
            onClick={() => close(state.typeToConfirm ? typed : true)}>{state.confirmLabel || 'Confirmar'}</button>
        </>}>
          <div className="pre ink2">{state.message}</div>
          {state.typeToConfirm && (
            <label className="field"><span className="label">Digite <b>{state.typeToConfirm}</b> para confirmar</span>
              <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus /></label>
          )}
        </Modal>
      )}
    </ConfirmCtx.Provider>
  );
}

// ---------- campos ----------
export function AutoTextarea({ value, onChange, className = 'textarea', minRows = 3, ...rest }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight + 2, minRows * 24)}px`;
  }, [value, minRows]);
  return <textarea ref={ref} className={className} value={value ?? ''} onChange={(e) => onChange(e.target.value)} rows={minRows} {...rest} />;
}

// Rótulo associado por "for" e dica por aria-describedby (o primeiro filho recebe o id).
export function Field({ label, hint, children, extra }) {
  const id = useId();
  const hid = hint ? `${id}-h` : undefined;
  const kids = Children.toArray(children);
  const first = kids[0];
  const main = isValidElement(first) && typeof first.type !== 'symbol'
    ? cloneElement(first, { id: first.props.id || id, ...(hid ? { 'aria-describedby': hid } : {}) }) : first;
  return (
    <div className="field">
      {label && <label className="label" htmlFor={first?.props?.id || id}>{label}{extra}</label>}
      {main}
      {kids.slice(1)}
      {hint && <span className="hint" id={hid}>{hint}</span>}
    </div>
  );
}

export function Chips({ options = [], value = [], onChange, single = false, allowCustom = false, labels }) {
  const [adding, setAdding] = useState(false);
  const [txt, setTxt] = useState('');
  const vals = single ? (value ? [value] : []) : (Array.isArray(value) ? value : []);
  const all = [...options, ...vals.filter((v) => !options.includes(v))];
  const toggle = (o) => {
    if (single) onChange(value === o ? '' : o);
    else onChange(vals.includes(o) ? vals.filter((x) => x !== o) : [...vals, o]);
  };
  const add = () => { const t = txt.trim(); if (t && !vals.includes(t)) onChange([...vals, t]); setTxt(''); setAdding(false); };
  return (
    <div className="chips" role={single ? 'radiogroup' : 'group'}>
      {all.map((o) => (
        <button type="button" key={o} className={`chip ${vals.includes(o) ? 'on' : ''}`} aria-pressed={vals.includes(o)} onClick={() => toggle(o)}>{labels?.[o] || o}</button>
      ))}
      {allowCustom && !adding && <button type="button" className="chip add" onClick={() => setAdding(true)}>+ outro</button>}
      {allowCustom && adding && (
        <span className="row nowrap">
          <input className="input" style={{ minHeight: 34, padding: '4px 10px', width: 220 }} autoFocus value={txt} onChange={(e) => setTxt(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } if (e.key === 'Escape') setAdding(false); }} placeholder="Descreva e tecle Enter" />
          <button type="button" className="btn sm" onClick={add}>Incluir</button>
        </span>
      )}
    </div>
  );
}

export const Spinner = ({ label }) => <span className="row nowrap muted"><span className="spin" aria-hidden />{label && <span>{label}</span>}</span>;
export const Busy = ({ on, children, label }) => (on ? <><Loader2 size={16} className="spin-icon" style={{ animation: 'spin .8s linear infinite' }} />{label || children}</> : children);

export function Empty({ icon: Icon, title, children }) {
  return <div className="empty">{Icon && <Icon size={42} />}<b className="ink2">{title}</b>{children}</div>;
}

export function Skeleton({ lines = 3 }) {
  return <div className="stack tight">{Array.from({ length: lines }, (_, i) => <div key={i} className="skeleton" style={{ width: `${90 - i * 12}%` }} />)}</div>;
}

// Executa uma ação assíncrona com estado de carregamento e notificação de erro.
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(null);
  const run = useCallback(async (key, fn, okMsg) => {
    setBusy(key);
    try { const r = await fn(); if (okMsg) toast(okMsg); return r; }
    catch (e) { if (e?.name !== 'AbortError') toast(e, 'err'); return undefined; }
    finally { setBusy(null); }
  }, [toast]);
  return [busy, run];
}

export function useDebounced(fn, ms) {
  const t = useRef(null);
  const f = useRef(fn);
  f.current = fn;
  const call = useCallback((...a) => { clearTimeout(t.current); t.current = setTimeout(() => f.current(...a), ms); }, [ms]);
  const flush = useCallback((...a) => { clearTimeout(t.current); return f.current(...a); }, []);
  useEffect(() => () => clearTimeout(t.current), []);
  return [call, flush];
}
