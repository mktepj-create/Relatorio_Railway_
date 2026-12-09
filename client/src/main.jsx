import { Component, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { ToastProvider, ConfirmProvider } from './ui.jsx';
import { reportClientError } from './api.js';
import './styles.css';

window.addEventListener('error', (e) => reportClientError(e.error || e.message));
window.addEventListener('unhandledrejection', (e) => { if (e.reason?.name !== 'AbortError' && !e.reason?.status) reportClientError(e.reason); });

class Boundary extends Component {
  state = { err: null };
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err) { reportClientError(err); }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <div className="content"><div className="card stack">
        <h2>Algo deu errado nesta tela</h2>
        <p className="ink2">Seus dados salvos não foram afetados. Rascunhos não enviados ficam guardados neste navegador e serão oferecidos para recuperação.</p>
        <div className="row"><button className="btn primary" onClick={() => location.reload()}>Recarregar</button><a className="btn" href="/">Ir para o painel</a></div>
      </div></div>
    );
  }
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Boundary>
      <BrowserRouter>
        <ToastProvider><ConfirmProvider><App /></ConfirmProvider></ToastProvider>
      </BrowserRouter>
    </Boundary>
  </StrictMode>,
);
