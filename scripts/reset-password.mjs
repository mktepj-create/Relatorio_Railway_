// Redefinição de emergência (para quem administra o servidor, ex.: shell da Railway):
//   node scripts/reset-password.mjs email@exemplo.com
// Gera uma senha temporária forte, encerra todas as sessões e marca a troca como recomendada.
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import pg from 'pg';

const email = String(process.argv[2] || '').trim().toLowerCase();
if (!email || !process.env.DATABASE_URL) { console.error('Uso: DATABASE_URL=... node scripts/reset-password.mjs email@exemplo.com'); process.exit(1); }
const temp = crypto.randomBytes(12).toString('base64url');
const c = new pg.Client({ connectionString: process.env.DATABASE_URL, ssl: /sslmode=require|railway|rlwy/.test(process.env.DATABASE_URL) ? { rejectUnauthorized: false } : undefined });
await c.connect();
const r = await c.query('UPDATE users SET password_hash=$2, password_weak=true, failed_attempts=0, locked_until=NULL, updated_at=now() WHERE email=$1 RETURNING id', [email, await bcrypt.hash(temp, 12)]);
if (!r.rowCount) { console.error('Usuário não encontrado.'); process.exit(2); }
await c.query('DELETE FROM auth_sessions WHERE user_id=$1', [r.rows[0].id]);
await c.query(`INSERT INTO audit_log(user_id, action, entity, entity_id, meta) VALUES ($1,'auth.password_reset_admin','user',$1,'{}')`, [r.rows[0].id]).catch(() => {});
await c.end();
console.log(`Senha temporária para ${email}: ${temp}\nEntre com ela e troque em Configurações › Segurança.`);
