import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState } from 'react';
import { Routes, Route, NavLink, useNavigate, useLocation, Link, Navigate } from 'react-router-dom';
import { LayoutDashboard, Users, FileText, LayoutTemplate, Settings as Cog, LogOut, Menu, Search, X, Sparkles, FileUp, ClipboardList } from 'lucide-react';
import { get, post, onUnauthorized } from './api.js';
import { Spinner } from './ui.jsx';
import Login from './pages/Login.jsx';
import Dashboard from './pages/Dashboard.jsx';
// Páginas carregadas sob demanda: o primeiro carregamento fica mais leve, principalmente no celular.
const Patients = lazy(() => import('./pages/Patients.jsx'));
const Patient = lazy(() => import('./pages/Patient.jsx'));
const Reports = lazy(() => import('./pages/Reports.jsx'));
const ReportWorkspace = lazy(() => import('./pages/ReportWorkspace.jsx'));
const Templates = lazy(() => import('./pages/Templates.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const AssistantPage = lazy(() => import('./pages/Assistant.jsx'));
const Imports = lazy(() => import('./pages/Imports.jsx'));
const ParentForm = lazy(() => import('./pages/ParentForm.jsx'));
const Forms = lazy(() => import('./pages/Forms.jsx'));
const FormVersion = lazy(() => import('./pages/FormVersion.jsx'));
const FormResponse = lazy(() => import('./pages/FormResponse.jsx'));
import { AssistantProvider, useAssistant } from './assistant/AssistantContext.jsx';
import AssistantDrawer, { AssistantButton } from './assistant/AssistantDrawer.jsx';
import { NotificationBell, BriefingBar } from './assistant/AssistantPanel.jsx';

const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);

export default function App() {
  // Área pública dos responsáveis: não usa login nem o menu da plataforma.
  if (location.pathname.startsWith('/formulario/')) return <Suspense fallback={<div className="content"><Spinner label="Carregando…" /></div>}><ParentForm /></Suspense>;
  return <ProApp />;
}

function ProApp() {
  const [state, setState] = useState({ loading: true, user: null, needsSetup: false, setupEnabled: false });
  const refresh = () => get('/auth/status').then((s) => setState({ loading: false, ...s })).catch(() => setState((x) => ({ ...x, loading: false })));
  useEffect(() => { refresh(); window.addEventListener('to:auth-refresh', refresh); const off = onUnauthorized(() => setState((x) => ({ ...x, user: null }))); return () => { off(); window.removeEventListener('to:auth-refresh', refresh); }; }, []); // eslint-disable-line
  if (state.loading) return <div className="content"><Spinner label="Carregando…" /></div>;
  if (!state.user) return <Login status={state} onDone={(user) => setState((x) => ({ ...x, user, needsSetup: false }))} />;
  return (
    <AuthCtx.Provider value={{ user: state.user, logout: async () => { await post('/auth/logout').catch(() => {}); setState((x) => ({ ...x, user: null })); } }}>
      <AssistantProvider><Shell /></AssistantProvider>
    </AuthCtx.Provider>
  );
}

function Shell() {
  const [open, setOpen] = useState(false);
  const { user, logout } = useAuth();
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  const wide = loc.pathname.startsWith('/relatorios/') || loc.pathname === '/assistente' || loc.pathname.startsWith('/importar/') || loc.pathname.startsWith('/questionarios/');
  const as = useAssistant();
  const nav = [
    ['/', 'Painel', LayoutDashboard], ['/assistente', as.name, Sparkles], ['/pacientes', 'Crianças', Users], ['/relatorios', 'Relatórios', FileText], ['/importar', 'Importar avaliações', FileUp], ['/questionarios', 'Questionários', ClipboardList],
    ['/modelos', 'Modelos de relatório', LayoutTemplate], ['/configuracoes', 'Configurações', Cog],
  ];
  return (
    <div className="app">
      <aside className={`side ${open ? 'open' : ''}`} aria-label="Menu principal">
        <div className="brand"><span className="brand-mark"><svg width="18" height="18" viewBox="0 0 32 32" aria-hidden><path d="M7 22c3-9 15-9 18 0" stroke="currentColor" strokeWidth="3.4" fill="none" strokeLinecap="round" /><circle cx="16" cy="10" r="3.6" fill="currentColor" /></svg></span>Relatórios TO</div>
        <nav className="nav">
          {nav.map(([to, label, Icon]) => <NavLink key={to} to={to} end={to === '/'}><Icon size={19} />{label}</NavLink>)}
        </nav>
        <div className="side-foot">
          <div className="user-chip"><span className="avatar">{(user.name || '?')[0]}</span><div style={{ minWidth: 0 }}><div className="title" style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>{user.name}</div><small>{user.email}</small></div></div>
          <button className="btn ghost" style={{ justifyContent: 'flex-start' }} onClick={logout}><LogOut size={18} />Sair</button>
        </div>
      </aside>
      <div className={`scrim ${open ? 'open' : ''}`} onClick={() => setOpen(false)} />
      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setOpen(true)} aria-label="Abrir menu"><Menu size={22} /></button>
          <QuickSearch />
          <NotificationBell />
          <AssistantButton />
        </header>
        <BriefingBar />
        {user.passwordWeak && <WeakPasswordBar />}
        <main className={`content ${wide ? 'wide' : ''}`}>
          <Suspense fallback={<Spinner label="Carregando…" />}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/pacientes" element={<Patients />} />
            <Route path="/pacientes/:id" element={<Patient />} />
            <Route path="/relatorios" element={<Reports />} />
            <Route path="/relatorios/:id" element={<ReportWorkspace />} />
            <Route path="/modelos" element={<Templates />} />
            <Route path="/modelos/:id" element={<Templates />} />
            <Route path="/configuracoes" element={<Settings />} />
            <Route path="/assistente" element={<AssistantPage />} />
            <Route path="/importar" element={<Imports />} />
            <Route path="/importar/:id" element={<Imports />} />
            <Route path="/questionarios" element={<Forms />} />
            <Route path="/questionarios/documentos/:id" element={<FormVersion />} />
            <Route path="/questionarios/respostas/:id" element={<FormResponse />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </Suspense>
        </main>
      </div>
      <AssistantDrawer />
    </div>
  );
}

// Aviso de senha fraca (a senha atual é fácil de adivinhar).
function WeakPasswordBar() {
  const [hide, setHide] = useState(false);
  if (hide) return null;
  return (
    <div className="banner warn" style={{ margin: '12px 24px 0', alignItems: 'center' }} role="alert">
      <span style={{ flex: 1 }}><b>Sua senha é fácil de adivinhar.</b> Como a plataforma guarda dados de saúde de crianças, troque por uma senha forte (frase longa ou combinação de letras, números e símbolos).</span>
      <Link className="btn sm" to="/configuracoes#seguranca">Trocar senha</Link>
      <button className="icon-btn sm" onClick={() => setHide(true)} aria-label="Fechar aviso"><X size={16} /></button>
    </div>
  );
}

// Busca rápida por criança (atalho: tecla "/").
function QuickSearch() {
  const [q, setQ] = useState('');
  const [list, setList] = useState(null);
  const [hl, setHl] = useState(0);
  const [focus, setFocus] = useState(false);
  const nav = useNavigate();
  const ref = useRef(null);
  useEffect(() => {
    const onKey = (e) => { if (e.key === '/' && !/input|textarea|select/i.test(document.activeElement?.tagName)) { e.preventDefault(); ref.current?.focus(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!q.trim()) { setList(null); return; }
    const ctrl = new AbortController();
    const t = setTimeout(() => get(`/patients?status=todos&q=${encodeURIComponent(q)}`, { signal: ctrl.signal }).then((r) => { setList(r.slice(0, 8)); setHl(0); }).catch(() => {}), 180);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [q]);
  const go = (p) => { setQ(''); setList(null); ref.current?.blur(); nav(`/pacientes/${p.id}`); };
  return (
    <div className="search">
      <Search size={18} />
      <input ref={ref} value={q} onChange={(e) => setQ(e.target.value)} onFocus={() => setFocus(true)} onBlur={() => setTimeout(() => setFocus(false), 150)}
        placeholder="Buscar criança (atalho: /)" aria-label="Buscar criança"
        onKeyDown={(e) => {
          if (!list?.length) return;
          if (e.key === 'ArrowDown') { e.preventDefault(); setHl((h) => Math.min(h + 1, list.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setHl((h) => Math.max(h - 1, 0)); }
          if (e.key === 'Enter') go(list[hl]);
          if (e.key === 'Escape') setQ('');
        }} />
      {q && <button className="icon-btn sm" style={{ position: 'absolute', right: 4, top: 3 }} onClick={() => setQ('')} aria-label="Limpar"><X size={16} /></button>}
      {focus && list && (
        <div className="search-pop">
          {list.length ? list.map((p, i) => (
            <Link key={p.id} to={`/pacientes/${p.id}`} className={i === hl ? 'hl' : ''} onMouseDown={(e) => { e.preventDefault(); go(p); }}>
              <span>{p.name || p.identifier}{p.status === 'arquivado' && <small> · arquivado</small>}</span><small>{p.age || ''}</small>
            </Link>
          )) : <div className="empty-line muted">Nenhuma criança encontrada.</div>}
        </div>
      )}
    </div>
  );
}
