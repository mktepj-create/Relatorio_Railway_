import { useNavigate, useLocation } from 'react-router-dom';
import { X } from 'lucide-react';
import { useAssistant } from './AssistantContext.jsx';
import AssistantPanel, { stateText } from './AssistantPanel.jsx';
import Orb from './Orb.jsx';

export function AssistantButton() {
  const as = useAssistant();
  return (
    <button className={`as-btn ${as.open ? 'on' : ''}`} onClick={() => as.setOpen(!as.open)} aria-expanded={as.open} title={`${as.name} (Ctrl+J)`} aria-label={`Abrir ${as.name}, ${stateText(as)}`}>
      <Orb state={as.status} level={as.level} size={30} label={as.name} />
      <span className="hide-mobile">{as.name}</span>
      {as.micOn && <span className="rec-dot" aria-label="Microfone ativo" />}
    </button>
  );
}

export default function AssistantDrawer() {
  const as = useAssistant();
  const nav = useNavigate();
  const loc = useLocation();
  if (!as.open || loc.pathname === '/assistente') return null;
  return (
    <aside className="as-drawer" aria-label={`Assistente ${as.name}`}>
      <button className="icon-btn sm as-close" onClick={() => as.setOpen(false)} aria-label="Fechar assistente"><X size={18} /></button>
      <AssistantPanel onExpand={() => { as.setOpen(false); nav('/assistente'); }} />
    </aside>
  );
}
