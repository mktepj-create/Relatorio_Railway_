import { useState } from 'react';
import { post } from '../api.js';
import { Field } from '../ui.jsx';

export default function Login({ status, onDone }) {
  const setup = status.needsSetup;
  const [f, setF] = useState({ email: '', password: '', name: '', code: '', confirm: '' });
  const [recover, setRecover] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    if ((setup || recover) && f.password !== f.confirm) return setErr('As senhas não conferem.');
    setBusy(true);
    try {
      const r = recover
        ? await post('/auth/recover', { email: f.email, code: f.code, next: f.password })
        : setup
        ? await post('/auth/setup', { code: f.code, name: f.name, email: f.email, password: f.password })
        : await post('/auth/login', { email: f.email, password: f.password });
      onDone(r.user);
    } catch (e2) { setErr(e2.message); } finally { setBusy(false); }
  };

  return (
    <div className="auth">
      <section className="auth-art">
        <div className="brand" style={{ padding: 0 }}><span className="brand-mark" style={{ background: 'rgb(255 255 255 / .16)' }}>
          <svg width="18" height="18" viewBox="0 0 32 32" aria-hidden><path d="M7 22c3-9 15-9 18 0" stroke="currentColor" strokeWidth="3.4" fill="none" strokeLinecap="round" /><circle cx="16" cy="10" r="3.6" fill="currentColor" /></svg>
        </span>Relatórios TO</div>
        <h1>Da observação clínica ao relatório pronto para revisão.</h1>
        <svg viewBox="0 0 520 300" aria-hidden>
          <defs><linearGradient id="g1" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#fff" stopOpacity=".95" /><stop offset="1" stopColor="#fff" stopOpacity=".8" /></linearGradient></defs>
          <path d="M60 10 L150 170 M240 10 L150 170" stroke="rgb(255 255 255 / .55)" strokeWidth="3" />
          <rect x="112" y="166" width="76" height="14" rx="7" fill="#f6c9b3" />
          <circle cx="150" cy="140" r="16" fill="#fff" />
          <path d="M136 160 q14 -10 28 0 v10 h-28z" fill="#fff" />
          <rect x="290" y="40" width="190" height="240" rx="10" fill="url(#g1)" />
          <rect x="314" y="66" width="120" height="10" rx="5" fill="#16706a" opacity=".85" />
          {[96, 114, 132, 162, 180, 198, 228, 246].map((y, i) => <rect key={y} x="314" y={y} width={i % 3 === 2 ? 96 : 142} height="7" rx="3.5" fill="#16706a" opacity=".22" />)}
          <circle cx="452" cy="262" r="22" fill="#c8572f" />
          <path d="M442 262 l7 7 l13 -14" stroke="#fff" strokeWidth="3.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M20 290 h480" stroke="rgb(255 255 255 / .35)" strokeWidth="2" />
        </svg>
        <p style={{ opacity: .85, maxWidth: 46 + 'ch' }}>Assistente para terapeutas ocupacionais com foco em Integração Sensorial de Ayres. A IA organiza e redige; a análise e a aprovação são sempre da terapeuta.</p>
      </section>
      <section className="auth-form">
        <form onSubmit={submit} noValidate>
          <div><h2>{setup ? 'Configuração inicial' : recover ? 'Recuperar acesso' : 'Entrar'}</h2><p className="ink2" style={{ marginTop: 4 }}>{setup ? 'Crie a conta da terapeuta responsável. O código de configuração é a variável SETUP_CODE definida no servidor.' : recover ? 'Use um dos códigos de recuperação gerados em Configurações › Segurança. Cada código vale uma vez.' : 'Acesso restrito à profissional responsável.'}</p></div>
          {setup && !status.setupEnabled && <div className="banner err">A configuração inicial está desativada: defina SETUP_CODE nas variáveis do servidor e reinicie.</div>}
          {setup && <Field label="Código de configuração"><input className="input" value={f.code} onChange={set('code')} autoComplete="off" required /></Field>}
          {setup && <Field label="Nome completo"><input className="input" value={f.name} onChange={set('name')} autoComplete="name" required /></Field>}
          <Field label="E-mail"><input className="input" type="email" value={f.email} onChange={set('email')} autoComplete="username" required /></Field>
          {recover && <Field label="Código de recuperação" hint="Formato XXXX-XXXX-XXXX"><input className="input" value={f.code} onChange={set('code')} autoComplete="one-time-code" autoCapitalize="characters" required /></Field>}
          <Field label={recover ? 'Nova senha' : 'Senha'} hint={setup || recover ? 'Mínimo de 10 caracteres; prefira uma frase longa.' : undefined}><input className="input" type="password" value={f.password} onChange={set('password')} autoComplete={setup || recover ? 'new-password' : 'current-password'} required /></Field>
          {(setup || recover) && <Field label="Confirme a senha"><input className="input" type="password" value={f.confirm} onChange={set('confirm')} autoComplete="new-password" required /></Field>}
          {err && <div className="banner err" role="alert">{err}</div>}
          <button className="btn primary block" disabled={busy}>{busy ? 'Aguarde…' : setup ? 'Criar conta e entrar' : recover ? 'Redefinir senha e entrar' : 'Entrar'}</button>
          {!setup && <button type="button" className="btn ghost block" onClick={() => { setRecover(!recover); setErr(''); }}>{recover ? 'Voltar para o login' : 'Esqueci minha senha'}</button>}
          {recover && <p className="muted" style={{ fontSize: 13, margin: 0 }}>Sem códigos? Quem administra o servidor pode gerar uma senha temporária com <code>node scripts/reset-password.mjs seu@email</code>.</p>}
        </form>
      </section>
    </div>
  );
}
