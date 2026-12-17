// Respostas de um questionário: o que os responsáveis informaram (preservado) e, à parte, as correções da terapeuta;
// análise das respostas, esclarecimentos, documento original preenchido e auditoria do arquivo exportado.
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Pencil, Undo2, MessageCircle, RotateCcw, Sparkles, FileCheck2, Download, ShieldCheck, AlertTriangle, CheckCircle2, XCircle, Eye, History } from 'lucide-react';
import { get, post, put, del, download, fmtDateTime } from '../api.js';
import { Modal, Field, Skeleton, Spinner, useToast, useConfirm } from '../ui.jsx';
import { RESP_STATUS } from './Forms.jsx';

const empty = (v) => v == null || v === '' || (Array.isArray(v) && !v.length);
const answerable = (b) => b.type === 'pergunta' && b.audience !== 'terapeuta' && b.answer_type !== 'nenhum';
const CAT = { erro_preenchimento: 'Erro de preenchimento', incompleta: 'Incompleta', divergencia: 'Divergência', interpretacao_clinica: 'Para sua interpretação clínica', esclarecimento: 'Pedir esclarecimento' };

export function show(b, v) {
  if (empty(v)) return '';
  if (b.answer_type === 'data') return String(v).split('-').reverse().join('/');
  if (Array.isArray(v)) return v.map((x) => b.options.find((o) => o.value === x)?.label || x).join('; ');
  if (typeof v === 'boolean') return v ? 'Sim' : 'Não';
  const o = b.options?.find((x) => x.value === String(v));
  return o ? (o.label && o.label !== o.value ? `${o.label} (${o.value})` : o.value) : String(v);
}

export default function FormResponse() {
  const { id } = useParams();
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const [edit, setEdit] = useState(null);
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState('');
  const [preview, setPreview] = useState(null);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();
  const load = () => get(`/forms/responses/${id}`).then(setD).catch(setErr);
  useEffect(() => { load(); }, [id]); // eslint-disable-line
  if (err) return <div className="card"><h2>Não encontrado</h2><p className="ink2">{err.message}</p></div>;
  if (!d) return <div className="card"><Skeleton lines={8} /></div>;
  const { response: r, version: v, patient, outputs } = d;
  const issues = r.analysis?.issues || [];
  const issuesBy = issues.reduce((m, i) => { (m[i.question_id] ||= []).push(i); return m; }, {});
  const qs = v.blocks.filter(answerable);
  const answered = qs.filter((b) => !empty(r.answers[b.id])).length;
  const last = outputs[0];
  const run = async (key, fn, ok) => { setBusy(key); try { const x = await fn(); if (ok) toast(ok); await load(); return x; } catch (e) { toast(e, 'err'); return null; } finally { setBusy(''); } };

  return (
    <>
      <div className="page-head">
        <div>
          <Link to={`/pacientes/${patient.id}#questionarios`} className="muted row" style={{ textDecoration: 'none', gap: 6, fontSize: 14 }}><ArrowLeft size={15} />{patient.name}</Link>
          <h1>{v.name}</h1>
          <p>{v.code} · versão {v.version} · {RESP_STATUS[r.status]}{r.submitted_at ? ` · enviado pelos responsáveis em ${fmtDateTime(r.submitted_at)}` : ''} · {answered}/{qs.length} respondidas{r.request?.respondent?.name ? ` · respondido por ${r.request.respondent.name}${r.request.respondent.relation ? ` (${r.request.respondent.relation})` : ''}` : ''}</p>
        </div>
        <div className="row">
          <button className="btn sm" disabled={!!busy} onClick={() => run('an', () => post(`/forms/responses/${id}/analyze`), 'Análise atualizada.')}>{busy === 'an' ? <Spinner /> : <Sparkles size={16} />}Analisar respostas</button>
          <button className="btn sm" disabled={!!busy || r.status === 'reaberto'} onClick={async () => { const m = await reopenAsk(confirm); if (m !== false) run('ro', () => post(`/forms/responses/${id}/reopen`, { message: m || '' }), 'Questionário reaberto — os responsáveis podem revisar pelo mesmo link.'); }}><RotateCcw size={16} />Reabrir para a família</button>
          <button className="btn primary" disabled={!!busy || (!answered && !Object.keys(r.edits || {}).length)} onClick={() => run('gen', () => post(`/forms/responses/${id}/outputs`), 'Documento preenchido e auditado.')}>{busy === 'gen' ? <Spinner label="Preenchendo e auditando…" /> : <><FileCheck2 size={17} />Preencher documento original</>}</button>
        </div>
      </div>

      <div className="stack">
        {last && <OutputCard o={last} older={outputs.slice(1)} onApprove={async () => {
          if (last.audit_status === 'pendente_revisao' && !(await confirm({ title: 'Aprovar com pendências', message: 'A auditoria apontou pendências. Confirme que você revisou cada uma antes de aprovar o documento.', confirmLabel: 'Revisei e aprovo' }))) return;
          run('ap', () => post(`/forms/outputs/${last.id}/approve`, { reviewed: true }), 'Documento aprovado.');
        }} onPreview={setPreview} />}

        {r.analysis && (
          <section className="card stack tight">
            <div className="card-head" style={{ marginBottom: 0 }}><h2 className="row"><Sparkles size={18} />Análise das respostas</h2><small className="muted">{fmtDateTime(r.analysis.at)} · as respostas nunca são alteradas pela análise</small></div>
            {r.analysis.summary && <p style={{ margin: 0 }}>{r.analysis.summary}</p>}
            {r.analysis.aiError && <small className="muted">{r.analysis.aiError}</small>}
            <div className="row">{Object.entries(CAT).map(([k, l]) => { const n = issues.filter((i) => i.category === k).length; return n ? <span key={k} className={`badge ${k === 'erro_preenchimento' || k === 'divergencia' ? 'rascunho' : ''}`}>{l}: {n}</span> : null; })}</div>
            {issues.length > 0 && <label className="row" style={{ fontSize: 14 }}><input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} />Mostrar só perguntas com apontamentos</label>}
          </section>
        )}

        {(r.clarifications || []).length > 0 && (
          <section className="card stack tight">
            <h2 className="row"><MessageCircle size={18} />Esclarecimentos com a família</h2>
            {r.clarifications.map((c) => <div key={c.id} className="banner" style={{ flexDirection: 'column', gap: 4 }}><b>{c.question}</b><span>{c.answer ? <>Resposta ({fmtDateTime(c.answeredAt)}): {c.answer}</> : <i>Aguardando resposta da família (aparece para ela no mesmo link).</i>}</span></div>)}
          </section>
        )}

        <section className="card">
          <div className="card-head"><h2>Respostas na ordem do documento original</h2><small className="muted">Respostas dos responsáveis preservadas; suas correções ficam separadas e identificadas.</small></div>
          {v.blocks.map((b) => {
            if (b.type === 'secao' || b.type === 'subtitulo') return onlyIssues ? null : <h3 key={b.id} style={{ margin: '16px 0 4px', color: 'var(--pri)' }}>{b.text}</h3>;
            if (!answerable(b)) return null;
            const iss = issuesBy[b.id] || [];
            if (onlyIssues && !iss.length) return null;
            const ed = r.edits?.[b.id];
            return (
              <div key={b.id} className="fq-ans">
                <div className="q">{b.number && <b>{b.number}. </b>}{b.text}</div>
                <div className="a">
                  <span><small className="muted">Responsáveis: </small>{show(b, r.answers[b.id]) || <i className="muted">sem resposta</i>}</span>
                  {ed && <span className="fq-edit"><b>Correção da terapeuta:</b> {show(b, ed.value) || <i>em branco</i>}{ed.reason ? <> — <i>{ed.reason}</i></> : ''} <small className="muted">({fmtDateTime(ed.at)})</small></span>}
                  {iss.map((i, k) => <small key={k} style={{ color: i.severity === 'baixa' ? 'var(--ink-3)' : 'var(--warn)' }}><AlertTriangle size={12} /> {CAT[i.category]}: {i.problem}{i.suggestion_for_therapist ? ` ${i.suggestion_for_therapist}` : ''}</small>)}
                  <div className="row" style={{ gap: 2 }}>
                    <button className="btn ghost sm" onClick={() => setEdit(b)}><Pencil size={13} />{ed ? 'Alterar correção' : 'Corrigir / complementar'}</button>
                    {ed && <button className="btn ghost sm" onClick={() => run('ud', () => del(`/forms/responses/${id}/edits/${b.id}`), 'Correção desfeita.')}><Undo2 size={13} />Desfazer</button>}
                    <button className="btn ghost sm" onClick={() => setAsk({ block: b.id, question: iss.find((i) => i.question_for_family)?.question_for_family || '' })}><MessageCircle size={13} />Pedir esclarecimento</button>
                  </div>
                </div>
              </div>
            );
          })}
        </section>

        {(r.history || []).length > 0 && (
          <details className="card"><summary style={{ cursor: 'pointer', fontWeight: 600 }}><History size={16} style={{ verticalAlign: -3 }} /> Histórico de alterações ({r.history.length})</summary>
            <ul className="fq-checks" style={{ marginTop: 10 }}>{[...r.history].reverse().map((h, i) => <li key={i}><small className="muted" style={{ minWidth: 120 }}>{fmtDateTime(h.at)}</small><span>{h.by === 'terapeuta' ? 'Terapeuta' : 'Responsáveis'}: {h.action.replace(/_/g, ' ')}{h.block ? ` (item ${v.blocks.find((b) => b.id === h.block)?.number || h.block})` : ''}{h.reason ? ` — ${h.reason}` : ''}</span></li>)}</ul>
          </details>
        )}
      </div>

      {edit && <EditAnswer b={edit} current={r.edits?.[edit.id]?.value ?? r.answers[edit.id]} original={r.answers[edit.id]} onClose={() => setEdit(null)} onSave={async (value, reason) => { const ok = await run('ed', () => put(`/forms/responses/${id}/edits/${edit.id}`, { value, reason }), 'Correção registrada (a resposta original foi preservada).'); if (ok) setEdit(null); }} />}
      {ask && <AskFamily init={ask} onClose={() => setAsk(null)} onSend={async (q) => { const ok = await run('ask', () => post(`/forms/responses/${id}/clarifications`, { block: ask.block, question: q }), 'Pergunta registrada. A família verá no mesmo link — reenvie o link se precisar avisá-la.'); if (ok) setAsk(null); }} />}
      {preview && <Modal size="xl" title="Pré-visualização do documento preenchido" onClose={() => setPreview(null)}><iframe title="Documento" src={`/api/forms/outputs/${preview}/download?format=pdf&inline=1`} style={{ width: '100%', height: '75vh', border: 0 }} /></Modal>}
    </>
  );
}

async function reopenAsk(confirm) {
  const ok = await confirm({ title: 'Reabrir para a família', message: 'Os responsáveis poderão revisar e reenviar as respostas pelo mesmo link (se ainda estiver válido). As respostas atuais e suas correções são preservadas.', confirmLabel: 'Reabrir' });
  return ok ? '' : false;
}

function OutputCard({ o, older, onApprove, onPreview }) {
  const toast = useToast();
  const t = o.technical || {};
  const icon = o.audit_status === 'aprovado' ? <CheckCircle2 size={20} color="var(--ok)" /> : o.audit_status === 'erro_documento' ? <XCircle size={20} color="var(--err)" /> : <AlertTriangle size={20} color="var(--warn)" />;
  return (
    <section className="card stack tight" style={{ borderColor: o.audit_status === 'erro_documento' ? 'var(--err)' : o.audit_status === 'aprovado' ? 'var(--ok)' : 'var(--warn)' }}>
      <div className="card-head" style={{ marginBottom: 0 }}>
        <h2 className="row">{icon}Documento original preenchido — v{o.seq}</h2>
        <div className="row"><span className={`badge aud-${o.audit_status}`}>Auditoria: {o.statusLabel}</span>{o.approved_at ? <span className="badge aprovado">Aprovado pela terapeuta em {fmtDateTime(o.approved_at)}</span> : <span className="badge">Aguardando sua aprovação</span>}</div>
      </div>
      <small className="muted">{o.filename} · auditado em {fmtDateTime(o.checkedAt)} sobre o próprio arquivo exportado</small>
      <ul className="fq-checks">{(t.checks || []).map((c, i) => <li key={i}>{c.ok ? <CheckCircle2 size={16} color="var(--ok)" /> : <XCircle size={16} color="var(--err)" />}<span>{c.name}{c.detail ? <small className="muted"> — {c.detail}</small> : null}</span></li>)}</ul>
      {t.problems?.length > 0 && <div className="banner warn" style={{ flexDirection: 'column', gap: 2 }}>{t.problems.map((p, i) => <span key={i}>• {p.text}</span>)}</div>}
      {o.intelligent && (o.intelligent.issues?.length > 0 || o.intelligent.error) && (
        <details><summary style={{ cursor: 'pointer', fontWeight: 600 }}>Camada inteligente: {o.intelligent.issues?.length || 0} apontamento(s)</summary>
          {o.intelligent.error && <small className="muted">{o.intelligent.error}</small>}
          {o.intelligent.summary && <p>{o.intelligent.summary}</p>}
          <ul>{(o.intelligent.issues || []).map((i, k) => <li key={k}>[{CAT[i.category]} · {i.severity}] {i.problem}</li>)}</ul>
        </details>
      )}
      <details><summary style={{ cursor: 'pointer', fontWeight: 600 }}>Conferência pergunta a pergunta ({(t.rows || []).length})</summary>
        <div style={{ overflowX: 'auto' }}><table className="fq-table"><thead><tr><th></th><th>Pergunta</th><th>Resposta original</th><th>Inserida</th><th>Campo</th><th>No arquivo exportado</th></tr></thead>
          <tbody>{(t.rows || []).map((r) => <tr key={r.block}><td>{r.ok ? '✓' : <b style={{ color: 'var(--err)' }}>✗</b>}</td><td>{r.number ? `${r.number}. ` : ''}{r.question.slice(0, 90)}</td><td>{r.original}</td><td>{r.inserted}{r.edited ? ' (corrigida)' : ''}</td><td><small>{r.target}</small></td><td>{r.inFile}</td></tr>)}</tbody></table></div>
      </details>
      <div className="row">
        <button className="btn sm" onClick={() => onPreview(o.id)}><Eye size={15} />Pré-visualizar</button>
        <button className="btn sm" onClick={() => download(`/forms/outputs/${o.id}/download`).catch((e) => toast(e, 'err'))}><Download size={15} />Baixar ({o.filename?.split('.').pop()?.toUpperCase()})</button>
        {o.pdf_file_id && o.pdf_file_id !== o.file_id && <button className="btn sm" onClick={() => download(`/forms/outputs/${o.id}/download?format=pdf`).catch((e) => toast(e, 'err'))}><Download size={15} />Baixar PDF</button>}
        {!o.approved_at && o.audit_status !== 'erro_documento' && <button className="btn sm primary" onClick={onApprove}><ShieldCheck size={15} />Aprovar documento</button>}
        {o.audit_status === 'erro_documento' && <small style={{ color: 'var(--err)' }}>Documentos com erro não podem ser aprovados. Corrija e gere de novo.</small>}
      </div>
      {older.length > 0 && <small className="muted">Versões anteriores preservadas: {older.map((x) => `v${x.seq} (${x.statusLabel})`).join(', ')} — disponíveis nos documentos da criança.</small>}
    </section>
  );
}

function EditAnswer({ b, current, original, onClose, onSave }) {
  const [value, setValue] = useState(current ?? (b.answer_type === 'multipla_escolha' ? [] : ''));
  const [reason, setReason] = useState('');
  return (
    <Modal title="Corrigir / complementar resposta" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancelar</button><button className="btn primary" onClick={() => onSave(value === '' ? null : value, reason)}>Registrar correção</button></>}>
      <div className="stack">
        <div><b>{b.number ? `${b.number}. ` : ''}{b.text}</b></div>
        <div className="banner"><span>Resposta dos responsáveis (preservada): <b>{show(b, original) || 'sem resposta'}</b></span></div>
        {b.options?.length && b.answer_type !== 'multipla_escolha' ? (
          <div className="chips">{b.options.map((o) => <button key={o.value} className={`chip ${String(value) === o.value ? 'on' : ''}`} onClick={() => setValue(String(value) === o.value ? '' : o.value)}>{o.label && o.label !== o.value ? `${o.label} (${o.value})` : o.value}</button>)}</div>
        ) : b.answer_type === 'multipla_escolha' ? (
          <div className="chips">{b.options.map((o) => { const arr = Array.isArray(value) ? value : []; const on = arr.includes(o.value); return <button key={o.value} className={`chip ${on ? 'on' : ''}`} onClick={() => setValue(on ? arr.filter((x) => x !== o.value) : [...arr, o.value])}>{o.label || o.value}</button>; })}</div>
        ) : b.answer_type === 'sim_nao' ? (
          <div className="chips">{[[true, 'Sim'], [false, 'Não']].map(([x, l]) => <button key={l} className={`chip ${value === x ? 'on' : ''}`} onClick={() => setValue(x)}>{l}</button>)}</div>
        ) : b.answer_type === 'data' ? <input type="date" className="input" value={value || ''} onChange={(e) => setValue(e.target.value)} />
          : <textarea className="textarea" rows={3} value={value || ''} onChange={(e) => setValue(e.target.value)} />}
        <Field label="Motivo (fica no histórico)"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: confirmado por telefone com a mãe" /></Field>
      </div>
    </Modal>
  );
}

function AskFamily({ init, onClose, onSend }) {
  const [q, setQ] = useState(init.question || '');
  return (
    <Modal title="Pedir esclarecimento à família" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={q.trim().length < 3} onClick={() => onSend(q)}>Registrar pergunta</button></>}>
      <Field label="Pergunta para os responsáveis" hint="Aparece para a família na página do questionário, pelo mesmo link."><textarea className="textarea" rows={3} value={q} onChange={(e) => setQ(e.target.value)} /></Field>
    </Modal>
  );
}
