// Criptografia em repouso: AES-256-GCM com IV aleatório por registro.
// Formato: [1 byte versão][12 bytes IV][16 bytes tag][ciphertext]
import crypto from 'node:crypto';
import { config } from '../config.js';

const VERSION = 1;

export function sealBuffer(buf) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', config.encryptionKey, iv);
  const enc = Buffer.concat([cipher.update(buf), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), enc]);
}

export function openBuffer(blob) {
  if (!blob) return null;
  const b = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  if (b[0] !== VERSION) throw new Error('Formato de dado criptografado desconhecido');
  const iv = b.subarray(1, 13);
  const tag = b.subarray(13, 29);
  const decipher = crypto.createDecipheriv('aes-256-gcm', config.encryptionKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(b.subarray(29)), decipher.final()]);
}

export const seal = (obj) => sealBuffer(Buffer.from(JSON.stringify(obj ?? null), 'utf8'));
export const open = (blob) => (blob ? JSON.parse(openBuffer(blob).toString('utf8')) : null);

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

// Criptografia de arquivos de backup com senha escolhida pela terapeuta (scrypt + AES-GCM).
export function sealWithPassphrase(buf, passphrase) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([Buffer.from('TOBK1'), salt, iv, c.getAuthTag(), enc]);
}

export function openWithPassphrase(buf, passphrase) {
  if (buf.subarray(0, 5).toString() !== 'TOBK1') throw new Error('Arquivo de backup inválido');
  const salt = buf.subarray(5, 21), iv = buf.subarray(21, 33), tag = buf.subarray(33, 49);
  const key = crypto.scryptSync(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(buf.subarray(49)), d.final()]);
}
