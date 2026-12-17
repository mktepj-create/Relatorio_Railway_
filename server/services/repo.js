// Acesso a dados com descriptografia e checagem de propriedade (cada profissional só acessa o que é seu).
import { q, one } from '../db/pool.js';
import { safeMime } from '../lib/fileType.js';
import { open, seal, sha256, sealBuffer, openBuffer } from '../lib/crypto.js';
import { notFound } from '../lib/http.js';

const plain = (row, extra = {}) => {
  const { data, content, ...rest } = row;
  return { ...rest, ...(data ? open(data) : {}), ...extra };
};

export const mapPatient = (row) => plain(row);

export async function getPatient(userId, id) {
  if (!isUuid(id)) throw notFound('Paciente');
  const row = await one('SELECT * FROM patients WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!row) throw notFound('Paciente');
  return mapPatient(row);
}

export function mapReport(row, { withContent = true } = {}) {
  const { data, content, ...rest } = row;
  const d = data ? open(data) : {};
  return { ...rest, ...d, content: withContent && content ? open(content) : (withContent ? null : undefined) };
}

export async function getReport(userId, id) {
  if (!isUuid(id)) throw notFound('Relatório');
  const row = await one('SELECT * FROM reports WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!row) throw notFound('Relatório');
  return mapReport(row);
}

export async function getTemplate(userId, id) {
  if (!isUuid(id)) throw notFound('Modelo');
  const row = await one('SELECT * FROM templates WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!row) throw notFound('Modelo');
  return plain(row);
}

export const mapTemplate = (row) => plain(row);
export const mapGeneric = (row) => plain(row);

export async function saveFile(userId, { filename, mime, buffer }) {
  mime = safeMime(buffer, filename, mime);
  const row = await one(
    'INSERT INTO files(owner_id, filename, mime, size, sha256, data) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, mime, size, created_at',
    [userId, seal(filename), mime, buffer.length, sha256(buffer), sealBuffer(buffer)],
  );
  return { ...row, filename };
}

export async function getFile(userId, id) {
  if (!isUuid(id)) throw notFound('Arquivo');
  const row = await one('SELECT * FROM files WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!row) throw notFound('Arquivo');
  return { id: row.id, filename: open(row.filename), mime: row.mime, size: row.size, buffer: openBuffer(row.data) };
}

export async function deleteFile(userId, id) {
  await q('DELETE FROM files WHERE id=$1 AND owner_id=$2', [id, userId]);
}

export const isUuid = (s) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export function patientName(p) {
  return p?.name || p?.identifier || 'Paciente';
}
