// Camada proativa: identifica o que merece atenção da terapeuta, sem excesso de alertas.
import { q } from '../db/pool.js';
import { open } from '../lib/crypto.js';
import { loadRegistry } from './registry.js';
import { kindLabel } from '../../shared/schema.js';

const TZ = 'America/Sao_Paulo';
export const spDate = (d = new Date()) => d.toLocaleDateString('sv-SE', { timeZone: TZ });
export const spTime = (d = new Date()) => d.toLocaleTimeString('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
export const spWeekday = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
const addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fmt = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('/') : '');
const DAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const SEV = { alta: 0, media: 1, baixa: 2 };

export async function computeItems(userId, settings) {
  const pa = settings.assistant?.proactive || {};
  const reg = await loadRegistry(userId, settings);
  const name = (pid) => (reg.byId.get(pid) ? reg.display(reg.byId.get(pid)) : 'criança');
  const today = spDate();
  const nowHM = spTime();
  const items = [];

  const reports = (await q(`SELECT id, patient_id, kind, status, assessment_date, updated_at, data FROM reports WHERE owner_id=$1 AND status IN ('rascunho','em_revisao')`, [userId])).rows;
  for (const r of reports) {
    const d = open(r.data);
    if (r.status === 'em_revisao') {
      const openIssues = (d.review?.issues || []).filter((i) => i.state === 'aberto');
      const contra = openIssues.filter((i) => i.category === 'contradicao').length;
      items.push({ key: `revisao:${r.id}`, kind: 'relatorio_revisao', severity: contra ? 'alta' : 'media', patient_id: r.patient_id, report_id: r.id,
        title: `${kindLabel(r.kind)} de ${name(r.patient_id)} aguardando revisão`,
        detail: openIssues.length ? `${openIssues.length} alerta(s) em aberto${contra ? `, ${contra} de informações divergentes` : ''}.` : 'Pronto para aprovação.',
        action: { type: 'navigate', to: `/relatorios/${r.id}`, stage: 'review' } });
    } else {
      const days = Math.floor((Date.now() - new Date(r.updated_at).getTime()) / 86400000);
      if (days >= (pa.staleDraftDays ?? 3)) {
        items.push({ key: `rascunho:${r.id}:${spDate(new Date(r.updated_at))}`, kind: 'relatorio_parado', severity: 'baixa', patient_id: r.patient_id, report_id: r.id,
          title: `${kindLabel(r.kind)} de ${name(r.patient_id)} parado há ${days} dias`,
          detail: d.progress != null ? `Preenchimento em ${d.progress}%.` : 'Rascunho em andamento.', action: { type: 'navigate', to: `/relatorios/${r.id}` } });
      }
    }
  }

  // Reavaliações: data do cadastro ou última avaliação aprovada + intervalo configurado.
  const evals = (await q(`SELECT patient_id, max(assessment_date) d FROM reports WHERE owner_id=$1 AND status='aprovado' AND kind IN ('avaliacao_inicial','reavaliacao') GROUP BY patient_id`, [userId])).rows;
  const lastEval = Object.fromEntries(evals.map((e) => [e.patient_id, e.d]));
  const months = settings.reassessmentMonths || 6;
  const horizon = addDays(today, pa.reassessmentDays ?? 15);
  for (const p of reg.entries.filter((e) => e.status === 'ativo')) {
    let due = p.nextReassessment;
    if (!due && lastEval[p.id]) { const d = new Date(`${lastEval[p.id]}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + months); due = d.toISOString().slice(0, 10); }
    if (due && due <= horizon) {
      const overdue = due < today;
      items.push({ key: `reaval:${p.id}:${due}`, kind: 'reavaliacao', severity: overdue ? 'alta' : 'media', patient_id: p.id,
        title: `Reavaliação de ${reg.display(p)} ${overdue ? 'vencida desde' : 'prevista para'} ${fmt(due)}`, detail: p.nextReassessment ? 'Data definida no cadastro.' : `${months} meses após a última avaliação aprovada.`,
        due, action: { type: 'navigate', to: `/pacientes/${p.id}#relatorios` } });
    }
  }

  // Evoluções não registradas: atendimentos previstos na agenda da criança sem registro na data.
  const scheduled = reg.entries.filter((e) => e.status === 'ativo' && e.schedule?.length);
  if (scheduled.length) {
    const since = addDays(today, -7);
    const att = (await q('SELECT patient_id, session_date FROM attendances WHERE owner_id=$1 AND session_date >= $2', [userId, since])).rows;
    const done = new Set(att.map((a) => `${a.patient_id}:${a.session_date}`));
    for (const p of scheduled) {
      let count = 0;
      for (let i = 0; i <= 7 && count < 3; i++) {
        const day = addDays(today, -i);
        if (day < (p.startDate || p.createdDate)) continue;
        const slot = p.schedule.find((s) => s.weekday === spWeekday(day));
        if (!slot) continue;
        if (day === today && slot.time > nowHM) continue;
        if (done.has(`${p.id}:${day}`)) continue;
        count++;
        items.push({ key: `evolucao:${p.id}:${day}`, kind: 'evolucao_pendente', severity: i === 0 ? 'media' : 'baixa', patient_id: p.id,
          title: `Registrar a sessão de ${reg.display(p)} de ${day === today ? 'hoje' : `${DAYS[spWeekday(day)]}, ${fmt(day)}`}`, detail: `Atendimento previsto às ${slot.time} sem registro.`,
          date: day, action: { type: 'navigate', to: `/pacientes/${p.id}#atendimentos` } });
      }
    }
  }

  const endToday = new Date(`${today}T23:59:59-03:00`);
  for (const t of (await q(`SELECT id, due_at, data FROM assistant_tasks WHERE owner_id=$1 AND status='aberta' AND due_at <= $2`, [userId, endToday])).rows) {
    const d = open(t.data);
    const overdue = new Date(t.due_at) < new Date(`${today}T00:00:00-03:00`);
    items.push({ key: `tarefa:${t.id}`, kind: 'tarefa', severity: overdue ? 'alta' : 'media', task_id: t.id, title: d.title, detail: overdue ? `Atrasada desde ${fmt(spDate(new Date(t.due_at)))}.` : 'Prazo hoje.', action: { type: 'navigate', to: '/assistente#tarefas' } });
  }
  for (const r of (await q(`SELECT id, due_at, data, patient_id FROM assistant_reminders WHERE owner_id=$1 AND status='ativo' AND due_at <= now()`, [userId])).rows) {
    items.push({ key: `lembrete:${r.id}:${new Date(r.due_at).toISOString()}`, kind: 'lembrete', severity: 'media', reminder_id: r.id, patient_id: r.patient_id, title: open(r.data).text, detail: `Lembrete de ${fmt(spDate(new Date(r.due_at)))} às ${spTime(new Date(r.due_at))}.`, action: { type: 'navigate', to: '/assistente#tarefas' } });
  }
  for (const g of (await q(`SELECT id, patient_id, data FROM goals WHERE owner_id=$1 AND status='ativo'`, [userId])).rows) {
    const d = open(g.data);
    if (d.target_date && d.target_date < today) {
      items.push({ key: `objetivo:${g.id}:${d.target_date}`, kind: 'objetivo_vencido', severity: 'baixa', patient_id: g.patient_id, title: `Objetivo de ${name(g.patient_id)} passou da data-alvo`, detail: d.text.slice(0, 140), action: { type: 'navigate', to: `/pacientes/${g.patient_id}#plano` } });
    }
  }
  const imp = (await q(`SELECT count(*)::int n, min(created_at) first FROM imports WHERE owner_id=$1 AND status='revisao'`, [userId])).rows[0];
  if (imp?.n) {
    items.push({ key: `importacoes:${imp.n}:${spDate(new Date(imp.first))}`, kind: 'importacao_revisao', severity: 'media', title: `${imp.n} avaliação(ões) importada(s) aguardando sua revisão`, detail: 'Confira os dados identificados antes de salvar no prontuário.', action: { type: 'navigate', to: '/importar' } });
  }
  return items.sort((a, b) => SEV[a.severity] - SEV[b.severity]);
}

export async function notifications(userId, settings) {
  const items = await computeItems(userId, settings);
  const states = (await q('SELECT key, dismissed_until FROM notification_state WHERE owner_id=$1 AND dismissed_until > now()', [userId])).rows;
  const hidden = new Set(states.map((s) => s.key));
  return items.filter((i) => !hidden.has(i.key));
}

export async function dismiss(userId, key, hours) {
  const until = hours ? new Date(Date.now() + hours * 3600000) : new Date('2999-01-01');
  await q(`INSERT INTO notification_state(owner_id, key, dismissed_until) VALUES ($1,$2,$3)
           ON CONFLICT (owner_id, key) DO UPDATE SET dismissed_until=EXCLUDED.dismissed_until, updated_at=now()`, [userId, String(key).slice(0, 200), until]);
}

export function briefingSentence(items) {
  const c = (k) => items.filter((i) => i.kind === k).length;
  const parts = [];
  const plural = (n, s, p) => `${n} ${n === 1 ? s : p}`;
  if (c('relatorio_revisao')) parts.push(plural(c('relatorio_revisao'), 'relatório aguardando revisão', 'relatórios aguardando revisão'));
  if (c('reavaliacao')) parts.push(plural(c('reavaliacao'), 'reavaliação próxima ou vencida', 'reavaliações próximas ou vencidas'));
  if (c('evolucao_pendente')) parts.push(plural(c('evolucao_pendente'), 'sessão sem evolução registrada', 'sessões sem evolução registrada'));
  if (c('relatorio_parado')) parts.push(plural(c('relatorio_parado'), 'rascunho parado', 'rascunhos parados'));
  if (c('tarefa')) parts.push(plural(c('tarefa'), 'tarefa para hoje', 'tarefas para hoje'));
  if (c('lembrete')) parts.push(plural(c('lembrete'), 'lembrete', 'lembretes'));
  return parts;
}
