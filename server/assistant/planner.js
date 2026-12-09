// Tarefas e lembretes da terapeuta (criados por ela ou pela assistente).
import { q, one } from '../db/pool.js';
import { seal, open } from '../lib/crypto.js';
import { AppError, badRequest } from '../lib/http.js';

const mapTask = (r) => ({ id: r.id, status: r.status, due_at: r.due_at, patient_id: r.patient_id, report_id: r.report_id, created_at: r.created_at, completed_at: r.completed_at, ...open(r.data) });
const mapRem = (r) => ({ id: r.id, due_at: r.due_at, recurrence: r.recurrence, status: r.status, patient_id: r.patient_id, created_at: r.created_at, ...open(r.data) });

async function ownPatient(userId, id) {
  if (!id) return null;
  const r = await one('SELECT id FROM patients WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!r) throw badRequest('Criança não encontrada.');
  return r.id;
}
async function ownReport(userId, id) {
  if (!id) return null;
  const r = await one('SELECT id FROM reports WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!r) throw badRequest('Relatório não encontrado.');
  return r.id;
}

export function parseWhen(s) {
  if (!s) return null;
  const str = String(s).trim();
  const d = /^\d{4}-\d{2}-\d{2}$/.test(str) ? new Date(`${str}T09:00:00-03:00`) : new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(str) ? str : `${str}-03:00`);
  if (isNaN(d)) throw badRequest('Data/hora inválida.');
  return d;
}

export async function listTasks(userId, { includeDone = false } = {}) {
  const rows = (await q(`SELECT * FROM assistant_tasks WHERE owner_id=$1 ${includeDone ? '' : "AND status='aberta'"} ORDER BY status, due_at NULLS LAST, created_at DESC LIMIT 200`, [userId])).rows;
  return rows.map(mapTask);
}

export async function createTask(userId, { title, notes = '', due, patientId, reportId, origin = 'terapeuta' }) {
  const t = String(title || '').trim();
  if (t.length < 2) throw badRequest('Informe o título da tarefa.');
  const r = await one('INSERT INTO assistant_tasks(owner_id, due_at, patient_id, report_id, data) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [userId, parseWhen(due), await ownPatient(userId, patientId), await ownReport(userId, reportId), seal({ title: t.slice(0, 300), notes: String(notes).slice(0, 2000), origin })]);
  return mapTask(r);
}

export async function updateTask(userId, id, patch) {
  const cur = await one('SELECT * FROM assistant_tasks WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!cur) throw new AppError(404, 'Tarefa não encontrada.');
  const d = open(cur.data);
  const status = patch.status || cur.status;
  const data = { ...d, ...(patch.title != null ? { title: String(patch.title).slice(0, 300) } : {}), ...(patch.notes != null ? { notes: String(patch.notes).slice(0, 2000) } : {}) };
  const r = await one(`UPDATE assistant_tasks SET status=$3, due_at=$4, data=$5, updated_at=now(), completed_at=$6 WHERE id=$1 AND owner_id=$2 RETURNING *`,
    [id, userId, status, patch.due !== undefined ? parseWhen(patch.due) : cur.due_at, seal(data), status === 'concluida' ? (cur.completed_at || new Date()) : null]);
  return mapTask(r);
}

export async function deleteTask(userId, id) {
  await q('DELETE FROM assistant_tasks WHERE id=$1 AND owner_id=$2', [id, userId]);
}

export async function listReminders(userId, { includeDone = false } = {}) {
  const rows = (await q(`SELECT * FROM assistant_reminders WHERE owner_id=$1 ${includeDone ? '' : "AND status='ativo'"} ORDER BY due_at LIMIT 200`, [userId])).rows;
  return rows.map(mapRem);
}

export async function createReminder(userId, { text, when, recurrence = 'nenhuma', patientId }) {
  const t = String(text || '').trim();
  if (t.length < 2) throw badRequest('Informe o texto do lembrete.');
  const due = parseWhen(when);
  if (!due) throw badRequest('Informe quando o lembrete deve aparecer.');
  if (!['nenhuma', 'diaria', 'semanal', 'mensal'].includes(recurrence)) throw badRequest('Recorrência inválida.');
  const r = await one('INSERT INTO assistant_reminders(owner_id, due_at, recurrence, patient_id, data) VALUES ($1,$2,$3,$4,$5) RETURNING *',
    [userId, due, recurrence, await ownPatient(userId, patientId), seal({ text: t.slice(0, 500) })]);
  return mapRem(r);
}

// Concluir: lembretes recorrentes avançam para a próxima ocorrência.
export async function completeReminder(userId, id) {
  const cur = await one('SELECT * FROM assistant_reminders WHERE id=$1 AND owner_id=$2', [id, userId]);
  if (!cur) throw new AppError(404, 'Lembrete não encontrado.');
  if (cur.recurrence === 'nenhuma') {
    return mapRem(await one(`UPDATE assistant_reminders SET status='concluido', updated_at=now() WHERE id=$1 RETURNING *`, [id]));
  }
  const next = new Date(cur.due_at);
  const now = new Date();
  do {
    if (cur.recurrence === 'diaria') next.setDate(next.getDate() + 1);
    else if (cur.recurrence === 'semanal') next.setDate(next.getDate() + 7);
    else next.setMonth(next.getMonth() + 1);
  } while (next <= now);
  return mapRem(await one('UPDATE assistant_reminders SET due_at=$2, updated_at=now() WHERE id=$1 RETURNING *', [id, next]));
}

export async function deleteReminder(userId, id) {
  await q('DELETE FROM assistant_reminders WHERE id=$1 AND owner_id=$2', [id, userId]);
}
