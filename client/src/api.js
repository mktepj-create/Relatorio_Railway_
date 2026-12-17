// Cliente HTTP: cabeçalho anti-CSRF, mensagens de erro em português, uploads, downloads e streaming.

export class ApiError extends Error {
  constructor(status, message, data) { super(message); this.status = status; this.data = data; }
}

const listeners = new Set();
export const onUnauthorized = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

export async function api(path, { method = 'GET', body, form, signal } = {}) {
  const headers = { 'X-Requested-With': 'to-app' };
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, body: payload, signal, credentials: 'same-origin' });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, 'Sem conexão com o servidor. Verifique sua internet — suas alterações locais foram mantidas.');
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json().catch(() => ({})) : await res.text();
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) listeners.forEach((fn) => fn());
    throw new ApiError(res.status, data?.error || `Erro ${res.status}`, data);
  }
  return data;
}

export const get = (p, o) => api(p, o);
export const post = (p, body, o) => api(p, { ...o, method: 'POST', body: body ?? {} });
export const put = (p, body) => api(p, { method: 'PUT', body });
export const patch = (p, body) => api(p, { method: 'PATCH', body });
export const del = (p, body) => api(p, { method: 'DELETE', body });

export function upload(path, file, fields = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v != null) fd.append(k, v);
  fd.append('file', file);
  return api(path, { method: 'POST', form: fd });
}

// Baixa um arquivo (GET ou POST) e dispara o download no navegador.
export async function download(path, { method = 'GET', body, fallbackName = 'arquivo' } = {}) {
  const headers = { 'X-Requested-With': 'to-app' };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(`/api${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error || `Erro ${res.status}`, data);
  }
  const cd = res.headers.get('content-disposition') || '';
  const m = cd.match(/filename\*=UTF-8''([^;]+)/) || cd.match(/filename="([^"]+)"/);
  const name = m ? decodeURIComponent(m[1]) : fallbackName;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// Lê eventos SSE de uma requisição POST (geração do relatório).
export async function stream(path, body, { onEvent, signal }) {
  const res = await fetch(`/api${path}`, {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'X-Requested-With': 'to-app', 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error || 'Não foi possível iniciar a geração.', data);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = chunk.match(/^event: (.+)$/m)?.[1];
      const data = chunk.match(/^data: (.+)$/m)?.[1];
      if (ev && data) onEvent(ev, JSON.parse(data));
    }
  }
}

// Registro de erros do navegador no servidor.
let reported = 0;
export function reportClientError(err) {
  if (reported++ > 10) return;
  fetch('/api/system/client-errors', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'to-app' },
    body: JSON.stringify({ message: String(err?.message || err), stack: err?.stack || '', url: location.pathname }),
  }).catch(() => {});
}

// Armazenamento local seguro (rascunhos de recuperação).
export const local = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* sem armazenamento */ } },
};

export const fmtDate = (d) => {
  if (!d) return '';
  const s = String(d);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.split('-').reverse().join('/');
  const dt = new Date(s);
  return isNaN(dt) ? s : dt.toLocaleDateString('pt-BR');
};
export const fmtDateTime = (d) => (d ? new Date(d).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '');
export const todayISO = () => new Date().toLocaleDateString('sv-SE');

// Envio de vários arquivos de uma vez (campo "files").
export function uploadMany(path, files, fields = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v != null && v !== '') fd.append(k, v);
  for (const f of files) fd.append('files', f);
  return api(path, { method: 'POST', form: fd });
}
