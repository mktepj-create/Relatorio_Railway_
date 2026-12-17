// Painel, configurações, privacidade/IA, auditoria, retenção e backup.
import express from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { q, one, tx } from '../db/pool.js';
import { seal, open, sealBuffer, openBuffer, sealWithPassphrase, openWithPassphrase } from '../lib/crypto.js';
import { ah, parse, badRequest } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { getSettings, updateSettings } from '../services/settings.js';
import { saveFile, deleteFile } from '../services/repo.js';
import { getProvider, aiInfo } from '../ai/provider.js';
import { imageSize } from '../services/docxBuilder.js';
import { kindLabel } from '../../shared/schema.js';

export const systemRouter = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024 } });
const bigUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 500 * 1024 * 1024 } });

// ======================= Painel =======================
systemRouter.get('/dashboard', ah(async (req, res) => {
  const uid = req.user.id;
  const settings = await getSettings(uid);
  const [patients, reports, recent, upcoming, docs, sessions, imports] = await Promise.all([
    q("SELECT id, data, next_reassessment, status FROM patients WHERE owner_id=$1 AND status='ativo'", [uid]),
    q('SELECT status, count(*)::int n FROM reports WHERE owner_id=$1 GROUP BY status', [uid]),
    q(`SELECT r.id, r.kind, r.status, r.assessment_date, r.updated_at, r.data, p.data pdata, r.patient_id FROM reports r JOIN patients p ON p.id=r.patient_id AND p.owner_id=r.owner_id
       WHERE r.owner_id=$1 ORDER BY r.updated_at DESC LIMIT 8`, [uid]),
    q(`SELECT p.id, p.data, p.next_reassessment, (SELECT max(r.assessment_date) FROM reports r WHERE r.patient_id=p.id AND r.owner_id=p.owner_id AND r.status='aprovado' AND r.kind IN ('avaliacao_inicial','reavaliacao')) last_eval
       FROM patients p WHERE p.owner_id=$1 AND p.status='ativo'`, [uid]),
    q(`SELECT a.action, a.at, a.entity_id, a.meta, r.kind, r.patient_id, p.data pdata FROM audit_log a JOIN reports r ON r.id=a.entity_id AND r.owner_id=a.user_id JOIN patients p ON p.id=r.patient_id AND p.owner_id=r.owner_id
       WHERE a.user_id=$1 AND a.action IN ('report.export','report.approve') ORDER BY a.at DESC LIMIT 10`, [uid]),
    q(`SELECT count(*)::int n FROM attendances WHERE owner_id=$1 AND session_date >= (current_date - 30)`, [uid]),
    q(`SELECT count(*)::int n FROM imports WHERE owner_id=$1 AND status='revisao'`, [uid]),
  ]);
  // Questionários: o que precisa da terapeuta (respostas novas, documentos a conferir, documentos preenchidos a aprovar).
  const forms = await one(`SELECT
      (SELECT count(*)::int FROM form_responses r WHERE r.owner_id=$1 AND r.status='concluido' AND NOT EXISTS (SELECT 1 FROM form_outputs o WHERE o.response_id=r.id)) answered,
      (SELECT count(*)::int FROM form_versions WHERE owner_id=$1 AND status='conferencia') to_confer,
      (SELECT count(*)::int FROM (SELECT DISTINCT ON (response_id) approved_at, audit_status FROM form_outputs WHERE owner_id=$1 ORDER BY response_id, seq DESC) o WHERE o.approved_at IS NULL) to_approve`, [uid]).catch(() => ({ answered: 0, to_confer: 0, to_approve: 0 }));
  const byStatus = Object.fromEntries(reports.rows.map((r) => [r.status, r.n]));
  const pname = (d) => { const p = open(d); return p.name || p.identifier; };
  const months = settings.reassessmentMonths || 6;
  const today = new Date();
  const up = upcoming.rows.map((r) => {
    let due = r.next_reassessment;
    let source = 'definida no cadastro';
    if (!due && r.last_eval) { const d = new Date(`${r.last_eval}T12:00:00`); d.setMonth(d.getMonth() + months); due = d.toISOString().slice(0, 10); source = `${months} meses após a última avaliação`; }
    return due ? { patient_id: r.id, name: pname(r.data), due, source, overdue: new Date(`${due}T23:59:59`) < today } : null;
  }).filter(Boolean).filter((x) => (new Date(`${x.due}T12:00:00`) - today) / 86400000 <= 90).sort((a, b) => a.due.localeCompare(b.due));
  res.json({
    counts: { patients: patients.rows.length, rascunho: byStatus.rascunho || 0, em_revisao: byStatus.em_revisao || 0, aprovado: byStatus.aprovado || 0, sessions30: sessions.rows[0].n, imports_review: imports.rows[0].n, forms_answered: forms.answered, forms_to_confer: forms.to_confer, forms_to_approve: forms.to_approve },
    recent: recent.rows.map((r) => ({ id: r.id, kind: r.kind, status: r.status, assessment_date: r.assessment_date, updated_at: r.updated_at, title: open(r.data).title, patient_id: r.patient_id, patient_name: pname(r.pdata) })),
    upcoming: up,
    documents: docs.rows.map((d) => ({ action: d.action, at: d.at, report_id: d.entity_id, kind: kindLabel(d.kind), format: d.meta?.format, patient_id: d.patient_id, patient_name: pname(d.pdata) })),
  });
}));

// ======================= Configurações =======================
const settingsSchema = z.object({
  profile: z.object({ name: z.string().max(160), profession: z.string().max(120), council: z.string().max(60), councilNumber: z.string().max(60), specialties: z.string().max(300), city: z.string().max(120), clinic: z.string().max(200) }).partial().optional(),
  document: z.object({ headerText: z.string().max(1000), footerText: z.string().max(1000), fontFamily: z.string().max(60), fontSize: z.number().min(8).max(16), lineSpacing: z.number().min(1).max(2.5), includeSignature: z.boolean(), includeDateLine: z.boolean() }).partial().optional(),
  ai: z.object({ enabled: z.boolean(), pseudonymize: z.boolean(), childReference: z.enum(['primeiro_nome', 'nome_completo', 'iniciais', 'a_crianca']), requireConsent: z.boolean() }).partial().optional(),
  retention: z.object({ years: z.number().int().min(1).max(50) }).partial().optional(),
  reassessmentMonths: z.number().int().min(1).max(36).optional(),
  assistant: z.object({
    name: z.string().trim().min(1).max(40), addressAs: z.string().max(60), formality: z.number().int().min(0).max(2), humor: z.number().int().min(0).max(2),
    pseudonymizeNames: z.boolean(),
    voice: z.object({ stt: z.enum(['browser', 'server']), tts: z.enum(['browser', 'server', 'off']), browserVoice: z.string().max(200), serverVoice: z.string().max(80),
      rate: z.number().min(0.6).max(1.6), volume: z.number().min(0).max(1), speakReplies: z.boolean(), preferLocal: z.boolean() }).partial(),
    continuous: z.object({ wakeWord: z.boolean(), followUpSeconds: z.number().int().min(0).max(60), autoOffMinutes: z.number().int().min(1).max(120) }).partial(),
    proactive: z.object({ briefing: z.boolean(), spokenGreeting: z.boolean(), browserNotifications: z.boolean(), quietStart: z.string().regex(/^\d{2}:\d{2}$/), quietEnd: z.string().regex(/^\d{2}:\d{2}$/),
      maxPerDay: z.number().int().min(0).max(50), staleDraftDays: z.number().int().min(1).max(60), reassessmentDays: z.number().int().min(1).max(120) }).partial(),
    learning: z.object({ fromEdits: z.boolean(), autoApplyAfter: z.number().int().min(0).max(10) }).partial(),
  }).partial().optional(),
});

systemRouter.get('/settings', ah(async (req, res) => res.json(await getSettings(req.user.id))));

systemRouter.put('/settings', ah(async (req, res) => {
  const patch = parse(settingsSchema, req.body);
  const s = await updateSettings(req.user.id, patch);
  await audit(req, 'settings.update', null, null, { sections: Object.keys(patch) });
  res.json(s);
}));

for (const kind of ['logo', 'signature']) {
  systemRouter.post(`/settings/${kind}`, upload.single('file'), ah(async (req, res) => {
    if (!req.file) throw badRequest('Selecione uma imagem.');
    if (!imageSize(req.file.buffer)) throw badRequest('Envie uma imagem PNG ou JPG.');
    const s = await getSettings(req.user.id);
    const prop = kind === 'logo' ? 'logoFileId' : 'signatureFileId';
    if (s.document[prop]) await deleteFile(req.user.id, s.document[prop]);
    const f = await saveFile(req.user.id, { filename: req.file.originalname, mime: req.file.mimetype, buffer: req.file.buffer });
    const next = await updateSettings(req.user.id, { document: { [prop]: f.id } });
    await audit(req, `settings.${kind}_upload`);
    res.json(next);
  }));
  systemRouter.delete(`/settings/${kind}`, ah(async (req, res) => {
    const s = await getSettings(req.user.id);
    const prop = kind === 'logo' ? 'logoFileId' : 'signatureFileId';
    if (s.document[prop]) await deleteFile(req.user.id, s.document[prop]);
    res.json(await updateSettings(req.user.id, { document: { [prop]: null } }));
  }));
}

// ======================= IA: status e uso =======================
systemRouter.get('/ai', ah(async (req, res) => {
  const usage = await one(`SELECT count(*)::int calls, count(*) FILTER (WHERE NOT ok)::int errors, coalesce(sum(input_tokens),0)::bigint input, coalesce(sum(output_tokens),0)::bigint output
                           FROM ai_calls WHERE user_id=$1 AND at > now() - interval '30 days'`, [req.user.id]);
  const lastErrors = (await q(`SELECT task, error, at FROM ai_calls WHERE user_id=$1 AND NOT ok ORDER BY at DESC LIMIT 5`, [req.user.id])).rows;
  res.json({ ...aiInfo(), usage, lastErrors });
}));

systemRouter.post('/ai/test', ah(async (req, res) => {
  const p = await getProvider();
  res.json(await p.ping());
}));

// ======================= Auditoria e retenção =======================
systemRouter.get('/audit', ah(async (req, res) => {
  const rows = (await q('SELECT action, entity, entity_id, ip, meta, at FROM audit_log WHERE user_id=$1 ORDER BY at DESC LIMIT 300', [req.user.id])).rows;
  res.json(rows);
}));

systemRouter.get('/retention', ah(async (req, res) => {
  const s = await getSettings(req.user.id);
  const rows = (await q(`SELECT id, data, archived_at FROM patients WHERE owner_id=$1 AND status='arquivado' AND archived_at < now() - make_interval(years => $2)`, [req.user.id, s.retention.years])).rows;
  res.json({ years: s.retention.years, eligible: rows.map((r) => { const d = open(r.data); return { id: r.id, name: d.name || d.identifier, archived_at: r.archived_at }; }) });
}));

// ======================= Backup criptografado =======================
const TABLES = [
  { name: 'files', enc: ['filename'], buf: ['data'] },
  { name: 'patients', enc: ['data'] },
  { name: 'patient_files', enc: ['data'] },
  { name: 'templates', enc: ['data'] },
  { name: 'reports', enc: ['data', 'content'] },
  { name: 'report_sources', enc: ['data'] },
  { name: 'report_versions', enc: ['content'], via: 'report' },
  { name: 'chat_messages', enc: ['data'], via: 'report' },
  { name: 'attendances', enc: ['data'] },
  { name: 'goals', enc: ['data'] },
  { name: 'comparisons', enc: ['data'] },
  { name: 'imports', enc: ['data'] },
  { name: 'form_templates', enc: ['data'] },
  { name: 'form_versions', enc: ['data'] },
  { name: 'form_requests', enc: ['data'] },
  { name: 'form_responses', enc: ['answers', 'data'] },
  { name: 'form_outputs', enc: ['data'] },
  { name: 'form_learning', enc: ['data'] },
];

const backupLimiter = rateLimit({ windowMs: 60 * 60000, limit: 10, message: { error: 'Muitas operações de backup. Aguarde um pouco.' } });

systemRouter.post('/backup/export', backupLimiter, ah(async (req, res) => {
  const { passphrase } = parse(z.object({ passphrase: z.string().min(10, 'A senha do backup deve ter ao menos 10 caracteres').max(200) }), req.body);
  const uid = req.user.id;
  const out = { format: 'to-relatorios-backup', version: 1, exported_at: new Date().toISOString(), settings: await getSettings(uid), tables: {} };
  for (const t of TABLES) {
    const sql = t.via === 'report' ? `SELECT x.* FROM ${t.name} x JOIN reports r ON r.id=x.report_id WHERE r.owner_id=$1` : `SELECT * FROM ${t.name} WHERE owner_id=$1`;
    const rows = (await q(sql, [uid])).rows;
    out.tables[t.name] = rows.map((r) => {
      const o = { ...r };
      for (const c of t.enc) o[c] = r[c] ? open(r[c]) : null;
      for (const c of t.buf || []) o[c] = r[c] ? openBuffer(r[c]).toString('base64') : null;
      return o;
    });
  }
  const buf = sealWithPassphrase(Buffer.from(JSON.stringify(out)), passphrase);
  await audit(req, 'backup.export', null, null, { bytes: buf.length });
  const date = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="backup-relatorios-to-${date}.tobackup"`);
  res.send(buf);
}));

systemRouter.post('/backup/import', backupLimiter, bigUpload.single('file'), ah(async (req, res) => {
  if (!req.file) throw badRequest('Selecione o arquivo de backup.');
  const passphrase = String(req.body.passphrase || '');
  let data;
  try { data = JSON.parse(openWithPassphrase(req.file.buffer, passphrase).toString('utf8')); } catch { throw badRequest('Não foi possível abrir o backup: senha incorreta ou arquivo inválido.'); }
  if (data.format !== 'to-relatorios-backup') throw badRequest('Arquivo não é um backup desta plataforma.');
  const uid = req.user.id;
  // Um backup nunca pode se ligar a registros de outra conta deste servidor.
  for (const t of ['files', 'patients', 'templates', 'reports', 'attendances', 'goals', 'comparisons', 'patient_files']) {
    const ids = (data.tables[t] || []).map((r) => r.id).filter(Boolean);
    if (!ids.length) continue;
    const clash = await one(`SELECT count(*)::int n FROM ${t} WHERE id = ANY($1::uuid[]) AND owner_id <> $2`, [ids, uid]);
    if (clash.n) throw badRequest('Este backup contém registros que pertencem a outra conta deste servidor e não pode ser importado nesta conta.');
  }
  const counts = {};
  await tx(async (c) => {
    for (const t of TABLES) {
      let n = 0;
      for (const r of data.tables[t.name] || []) {
        const row = { ...r };
        if ('owner_id' in row) row.owner_id = uid;
        if ('created_by' in row) row.created_by = uid;
        if ('approved_by' in row && row.approved_by) row.approved_by = uid;
        if (t.name === 'reports') row.reference_report_id = null;
        for (const col of t.enc) row[col] = row[col] == null ? null : seal(row[col]);
        for (const col of t.buf || []) row[col] = row[col] == null ? null : sealBuffer(Buffer.from(row[col], 'base64'));
        const cols = Object.keys(row);
        const r2 = await c.query(`INSERT INTO ${t.name}(${cols.join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) ON CONFLICT DO NOTHING`, cols.map((k) => row[k]));
        n += r2.rowCount;
      }
      counts[t.name] = n;
    }
    // Referências entre relatórios gravadas após todos existirem.
    for (const r of data.tables.reports || []) {
      if (r.reference_report_id) await c.query('UPDATE reports SET reference_report_id=$2 WHERE id=$1 AND owner_id=$3 AND reference_report_id IS NULL AND EXISTS (SELECT 1 FROM reports WHERE id=$2 AND owner_id=$3)', [r.id, r.reference_report_id, uid]);
    }
  });
  await audit(req, 'backup.import', null, null, counts);
  res.json({ imported: counts });
}));

// ======================= Erros do navegador =======================
const errLimiter = rateLimit({ windowMs: 60000, limit: 20 });
systemRouter.post('/client-errors', errLimiter, ah(async (req, res) => {
  const b = req.body || {};
  await q('INSERT INTO client_errors(user_id, message, stack, url) VALUES ($1,$2,$3,$4)', [req.user?.id || null, String(b.message || '').slice(0, 500), String(b.stack || '').slice(0, 3000), String(b.url || '').slice(0, 300)]);
  res.json({ ok: true });
}));
