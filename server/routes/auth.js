import express from 'express';
import { weakPasswordReason } from '../lib/passwordStrength.js';
import bcrypt from 'bcryptjs';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import crypto from 'node:crypto';
import { q, one } from '../db/pool.js';
import { config } from '../config.js';
import { ah, parse, AppError } from '../lib/http.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';
import { defaultSettings, saveSettings } from '../services/settings.js';

const COOKIE = 'to_sid';
const MAX_FAILS = 8;
const LOCK_MINUTES = 15;
const DUMMY_HASH = bcrypt.hashSync('senha-ficticia-para-tempo-constante', 12);

const cookieOpts = () => ({
  httpOnly: true,
  secure: config.isProd,
  sameSite: 'strict',
  path: '/',
  maxAge: config.sessionHours * 3600 * 1000,
});

async function createSession(req, res, user) {
  const token = randomToken(32);
  const expires = new Date(Date.now() + config.sessionHours * 3600 * 1000);
  await q('INSERT INTO auth_sessions(id, user_id, expires_at, ip, user_agent) VALUES ($1,$2,$3,$4,$5)', [
    sha256(token), user.id, expires, req.ip, String(req.headers['user-agent'] || '').slice(0, 300),
  ]);
  res.cookie(COOKIE, token, cookieOpts());
}

export const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, passwordWeak: !!u.password_weak });

// Middleware: carrega o usuário a partir do cookie; expira sessões ociosas.
export const loadUser = ah(async (req, _res, next) => {
  const token = req.cookies?.[COOKIE];
  if (!token) return next();
  const row = await one(
    `SELECT s.id sid, s.last_seen_at, s.expires_at, u.* FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1`,
    [sha256(token)],
  );
  if (!row) return next();
  const idleMs = Date.now() - new Date(row.last_seen_at).getTime();
  if (new Date(row.expires_at) < new Date() || idleMs > config.idleMinutes * 60000) {
    await q('DELETE FROM auth_sessions WHERE id=$1', [row.sid]);
    return next();
  }
  if (idleMs > 60000) q('UPDATE auth_sessions SET last_seen_at=now() WHERE id=$1', [row.sid]).catch(() => {});
  req.user = { id: row.id, email: row.email, name: row.name, role: row.role, password_weak: row.password_weak };
  req.sessionId = row.sid;
  next();
});

export function requireAuth(req, _res, next) {
  if (!req.user) return next(new AppError(401, 'Sessão expirada. Entre novamente.'));
  next();
}

// Proteção CSRF: cookie SameSite=strict + cabeçalho obrigatório em requisições que alteram dados.
export function csrfGuard(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'to-app') return next(new AppError(403, 'Requisição bloqueada por segurança.'));
  next();
}

const loginLimiter = rateLimit({ windowMs: 15 * 60000, limit: 20, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true, // só tentativas erradas contam
  message: { error: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' } });

const passwordSchema = z.string().min(10, 'A senha deve ter pelo menos 10 caracteres').max(200);
const assertStrong = (pw, who) => { const r = weakPasswordReason(pw, who); if (r) throw new AppError(400, r); };

export const authRouter = express.Router();

authRouter.get('/status', ah(async (req, res) => {
  const { n } = await one('SELECT count(*)::int n FROM users');
  res.json({ needsSetup: n === 0, setupEnabled: !!config.setupCode, user: req.user ? publicUser(req.user) : null });
}));

authRouter.post('/setup', loginLimiter, ah(async (req, res) => {
  const body = parse(z.object({
    code: z.string().min(1), name: z.string().trim().min(2).max(120),
    email: z.string().trim().toLowerCase().email(), password: passwordSchema,
  }), req.body);
  if (!config.setupCode) throw new AppError(403, 'Configuração inicial desativada: defina SETUP_CODE no servidor.');
  const a = Buffer.from(body.code), b = Buffer.from(config.setupCode);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new AppError(403, 'Código de configuração incorreto.');
  const { n } = await one('SELECT count(*)::int n FROM users');
  if (n > 0) throw new AppError(409, 'A plataforma já foi configurada. Entre com sua conta.');
  assertStrong(body.password, { email: body.email, name: body.name });
  const hash = await bcrypt.hash(body.password, 12);
  const user = await one('INSERT INTO users(email, name, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING *', [body.email, body.name, hash, 'admin']);
  await saveSettings(user.id, defaultSettings(user.name));
  req.user = user;
  await audit(req, 'auth.setup', 'user', user.id);
  await createSession(req, res, user);
  res.json({ user: publicUser(user) });
}));

authRouter.post('/login', loginLimiter, ah(async (req, res) => {
  const body = parse(z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200) }), req.body);
  const user = await one('SELECT * FROM users WHERE email=$1', [body.email]);
  const fail = async () => {
    await audit(req, 'auth.login_failed', 'user', user?.id || null, { email_hash: sha256(body.email).slice(0, 12) });
    throw new AppError(401, 'E-mail ou senha incorretos.');
  };
  if (!user) { await bcrypt.compare(body.password, DUMMY_HASH); return fail(); } // tempo constante
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    throw new AppError(423, 'Conta temporariamente bloqueada por excesso de tentativas. Tente novamente em alguns minutos.');
  }
  const ok = await bcrypt.compare(body.password, user.password_hash);
  if (!ok) {
    const fails = user.failed_attempts + 1;
    await q('UPDATE users SET failed_attempts=$2, locked_until=$3 WHERE id=$1', [user.id, fails >= MAX_FAILS ? 0 : fails,
      fails >= MAX_FAILS ? new Date(Date.now() + LOCK_MINUTES * 60000) : null]);
    return fail();
  }
  const weak = !!weakPasswordReason(body.password, { email: user.email, name: user.name });
  await q('UPDATE users SET failed_attempts=0, locked_until=NULL, last_login_at=now(), password_weak=$2 WHERE id=$1', [user.id, weak]);
  user.password_weak = weak;
  req.user = user;
  await audit(req, 'auth.login', 'user', user.id);
  await createSession(req, res, user);
  res.json({ user: publicUser(user) });
}));

authRouter.post('/logout', ah(async (req, res) => {
  if (req.sessionId) await q('DELETE FROM auth_sessions WHERE id=$1', [req.sessionId]);
  if (req.user) await audit(req, 'auth.logout', 'user', req.user.id);
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
}));

authRouter.post('/password', requireAuth, ah(async (req, res) => {
  const body = parse(z.object({ current: z.string().min(1), next: passwordSchema }), req.body);
  const user = await one('SELECT * FROM users WHERE id=$1', [req.user.id]);
  if (!(await bcrypt.compare(body.current, user.password_hash))) throw new AppError(400, 'Senha atual incorreta.');
  assertStrong(body.next, { email: user.email, name: user.name });
  if (body.next === body.current) throw new AppError(400, 'A nova senha deve ser diferente da atual.');
  await q('UPDATE users SET password_hash=$2, password_weak=false, updated_at=now() WHERE id=$1', [user.id, await bcrypt.hash(body.next, 12)]);
  // Encerra as demais sessões por segurança.
  await q('DELETE FROM auth_sessions WHERE user_id=$1 AND id<>$2', [user.id, req.sessionId]);
  await audit(req, 'auth.password_changed', 'user', user.id);
  res.json({ ok: true });
}));

// ---------------- Recuperação de acesso (códigos de uso único, sem depender de e-mail)
const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => { const b = crypto.randomBytes(12); let s = ''; for (let i = 0; i < 12; i++) s += ALPH[b[i] % ALPH.length]; return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`; };
const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const codeHash = (userId, c) => sha256(`${userId}:${normCode(c)}`);

authRouter.get('/recovery-codes', requireAuth, ah(async (req, res) => {
  const r = await one('SELECT count(*) FILTER (WHERE used_at IS NULL)::int active, max(created_at) created_at FROM recovery_codes WHERE user_id=$1', [req.user.id]);
  res.json(r);
}));

authRouter.post('/recovery-codes', requireAuth, ah(async (req, res) => {
  const body = parse(z.object({ current: z.string().min(1, 'Informe a senha atual') }), req.body);
  const user = await one('SELECT * FROM users WHERE id=$1', [req.user.id]);
  if (!(await bcrypt.compare(body.current, user.password_hash))) throw new AppError(400, 'Senha atual incorreta.');
  const codes = Array.from({ length: 8 }, newCode);
  await q('DELETE FROM recovery_codes WHERE user_id=$1', [user.id]);
  for (const c of codes) await q('INSERT INTO recovery_codes(user_id, code_hash) VALUES ($1,$2)', [user.id, codeHash(user.id, c)]);
  await audit(req, 'auth.recovery_codes', 'user', user.id);
  res.json({ codes });
}));

authRouter.post('/recover', loginLimiter, ah(async (req, res) => {
  const body = parse(z.object({ email: z.string().trim().toLowerCase().email(), code: z.string().min(8).max(40), next: passwordSchema }), req.body);
  const user = await one('SELECT * FROM users WHERE email=$1', [body.email]);
  const row = user && await one('SELECT id FROM recovery_codes WHERE user_id=$1 AND code_hash=$2 AND used_at IS NULL', [user.id, codeHash(user.id, body.code)]);
  if (!row) {
    await audit(req, 'auth.recover_failed', 'user', user?.id || null, { email_hash: sha256(body.email).slice(0, 12) });
    throw new AppError(400, 'E-mail ou código de recuperação inválido (cada código só pode ser usado uma vez).');
  }
  assertStrong(body.next, { email: user.email, name: user.name });
  await q('UPDATE recovery_codes SET used_at=now() WHERE id=$1', [row.id]);
  await q('UPDATE users SET password_hash=$2, password_weak=false, failed_attempts=0, locked_until=NULL, updated_at=now() WHERE id=$1', [user.id, await bcrypt.hash(body.next, 12)]);
  await q('DELETE FROM auth_sessions WHERE user_id=$1', [user.id]);
  req.user = user;
  await audit(req, 'auth.password_recovered', 'user', user.id);
  await createSession(req, res, user);
  const left = await one('SELECT count(*)::int n FROM recovery_codes WHERE user_id=$1 AND used_at IS NULL', [user.id]);
  res.json({ user: publicUser({ ...user, password_weak: false }), codesLeft: left.n });
}));

authRouter.get('/sessions', requireAuth, ah(async (req, res) => {
  const r = await q('SELECT id, created_at, last_seen_at, ip, user_agent FROM auth_sessions WHERE user_id=$1 ORDER BY last_seen_at DESC', [req.user.id]);
  res.json(r.rows.map((s) => ({ ...s, id: s.id.slice(0, 12), current: s.id === req.sessionId })));
}));

authRouter.post('/sessions/revoke-others', requireAuth, ah(async (req, res) => {
  const r = await q('DELETE FROM auth_sessions WHERE user_id=$1 AND id<>$2', [req.user.id, req.sessionId]);
  await audit(req, 'auth.sessions_revoked', 'user', req.user.id, { count: r.rowCount });
  res.json({ revoked: r.rowCount });
}));
