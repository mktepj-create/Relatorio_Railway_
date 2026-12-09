import { useState } from 'react';
import { Brain, CheckCircle2, XCircle, AlertTriangle, HelpCircle, ListChecks, Search, RefreshCw } from 'lucide-react';
import { post, fmtDateTime } from '../api.js';
import { SOURCES, STEPS, fieldByKey } from '@shared/schema.js';

// Converte chaves técnicas de campos (ex.: sensorial.tatil.descricao) em rótulos legíveis.
const human = (t) => String(t || '').replace(/\b[a-z_]+\.[a-z_]+(?:\.[a-z_]+)?\b/g, (k) => { const f = fieldByKey(k); return f ? `${f.groupLabel} › ${f.label}` : k; });
import { AutoTextarea, Spinner, useAction, Empty } from '../ui.jsx';

export default function AnalysisPanel({ rep, setRep, values, onValues, missing, goToField, locked, onNext }) {
  const [busy, run] = useAction();
  const a = rep.analysis;
  const r = a?.result;
  const stale = a && rep.values_updated_at && new Date(rep.values_updated_at) > new Date(a.at);
  const analyze = () => run('an', async () => { const out = await post(`/reports/${rep.id}/analyze`); setRep((x) => ({ ...x, analysis: out })); }, 'Análise concluída.');
  const relation = (id, decision) => run(`rel-${id}`, async () => { const out = await post(`/reports/${rep.id}/analysis/relation`, { relation_id: id, decision }); setRep((x) => ({ ...x, analysis: out })); });
  const objective = missing.filter((m) => !m.info);
  const info = missing.filter((m) => m.info);
  return (
    <div className="stack" style={{ gap: 18 }}>
      <section className="card">
        <div className="card-head"><h2>Lacunas objetivas</h2><small>verificação automática, sem IA</small></div>
        {objective.length ? (
          <div className="stack tight">
            {objective.slice(0, 30).map((m) => (
              <div key={m.field_key} className="row between nowrap" style={{ borderBottom: '1px solid var(--line)', paddingBottom: 6 }}>
                <span><small className="muted">{STEPS[m.step]?.short} · </small>{m.label}</span>
                <button className="btn ghost sm" onClick={() => goToField(m.step)}>Preencher</button>
              </div>
            ))}
          </div>
        ) : <p className="ink2">Todos os campos principais das etapas estão preenchidos.</p>}
        {info.map((m, i) => <div key={i} className="banner mt">{m.label}</div>)}
      </section>

      <section className="card">
        <div className="card-head">
          <div><h2>Análise clínica com IA</h2>{a && <small>Realizada em {fmtDateTime(a.at)}</small>}</div>
          <button className="btn ai" disabled={!!busy || locked} onClick={analyze}>{busy === 'an' ? <><Spinner />Analisando…</> : <>{a ? <RefreshCw size={17} /> : <Brain size={17} />}{a ? 'Analisar novamente' : 'Analisar avaliação'}</>}</button>
        </div>
        {stale && <div className="banner warn" style={{ marginBottom: 12 }}><AlertTriangle size={18} />Os registros mudaram depois desta análise. Analise novamente para considerar as alterações.</div>}
        {!r ? (
          <Empty icon={Brain} title="Cruzamento dos dados ainda não realizado">
            <p style={{ maxWidth: 520 }}>A IA cruza os domínios, aponta relações possíveis entre processamento sensorial e participação, contradições, lacunas e perguntas complementares. Relações ficam como hipóteses até você confirmar.</p>
          </Empty>
        ) : (
          <div className="stack" style={{ gap: 18 }}>
            <p className="pre">{r.summary}</p>
            <Block icon={ListChecks} title="Achados por domínio" items={r.findings} render={(f) => (
              <><b>{f.domain}</b> — {f.finding} <span className="badge">{f.basis}</span>{f.evidence?.length > 0 && <div><small className="muted">Base: {f.evidence.map(human).join('; ')}</small></div>}</>
            )} />
            {r.relations?.length > 0 && (
              <div className="stack tight">
                <h3>Relações sensorial × participação</h3>
                <p className="hint">Somente relações confirmadas por você podem ser afirmadas no relatório.</p>
                {r.relations.map((rel) => {
                  const conf = a.confirmed?.includes(rel.id), rej = a.rejected?.includes(rel.id);
                  return (
                    <div key={rel.id} className="issue" style={{ borderLeft: `4px solid ${conf ? 'var(--ok)' : rej ? 'var(--line-2)' : 'var(--ai)'}`, opacity: rej ? 0.6 : 1 }}>
                      <div><b>{rel.sensory_aspect}</b> → {rel.occupational_impact}</div>
                      <small className="ink2">{rel.rationale}</small>
                      <div className="row">
                        <span className={`badge ${rel.support === 'sustentada pelos dados' ? 'aprovado' : 'em_revisao'}`}>{rel.support}</span>
                        <span className="spacer" />
                        {!locked && <>
                          <button className={`btn sm ${conf ? 'primary' : ''}`} onClick={() => relation(rel.id, conf ? 'limpar' : 'confirmar')}><CheckCircle2 size={15} />{conf ? 'Confirmada' : 'Confirmar'}</button>
                          <button className={`btn sm ${rej ? 'danger' : 'ghost'}`} onClick={() => relation(rel.id, rej ? 'limpar' : 'rejeitar')}><XCircle size={15} />{rej ? 'Rejeitada' : 'Rejeitar'}</button>
                        </>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <Block icon={AlertTriangle} title="Informações contraditórias" items={r.contradictions} render={(c) => <><b>{human(c.description)}</b><div><small>{human(c.suggestion)}</small></div></>} />
            <Block icon={Search} title="Lacunas apontadas pela IA" items={r.missing} render={(m) => <><span className={`badge ${m.importance === 'alta' ? 'err' : ''}`}>{m.importance}</span> <b>{human(m.label)}</b> — <small>{m.why}</small></>} />
            {r.questions?.length > 0 && (
              <div className="stack tight">
                <h3 className="row"><HelpCircle size={18} />Perguntas complementares</h3>
                {r.questions.map((q) => <Question key={q.id} q={q} rep={rep} answered={a.answers?.find((x) => x.question_id === q.id)} onSaved={(out) => { setRep((x) => ({ ...x, analysis: out.analysis })); onValues(out.values, out.missing); }} locked={locked} />)}
              </div>
            )}
            <Block title="Limitações da avaliação" items={r.limitations} render={(t) => t} />
            <Block title="Pontos para investigação adicional" items={r.further_investigation} render={(t) => t} />
          </div>
        )}
      </section>
      <div className="row" style={{ justifyContent: 'flex-end' }}><button className="btn primary" onClick={onNext}>Ir para o documento</button></div>
    </div>
  );
}

function Block({ icon: Icon, title, items, render }) {
  if (!items?.length) return null;
  return (
    <div className="stack tight">
      <h3 className="row">{Icon && <Icon size={18} />}{title}</h3>
      <ul style={{ margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 6 }}>{items.map((it, i) => <li key={i}>{render(it)}</li>)}</ul>
    </div>
  );
}

function Question({ q, rep, answered, onSaved, locked }) {
  const [txt, setTxt] = useState(answered?.answer || '');
  const [src, setSrc] = useState('obs');
  const [busy, run] = useAction();
  return (
    <div className="card flat stack tight" style={{ background: 'var(--panel-2)' }}>
      <b>{q.question}</b>
      <small className="muted">{q.reason}</small>
      {!locked && <>
        <AutoTextarea value={txt} onChange={setTxt} minRows={1} placeholder="Sua resposta (fica registrada no formulário)" />
        <div className="row">
          <select className="select" style={{ maxWidth: 260 }} value={src} onChange={(e) => setSrc(e.target.value)} aria-label="Fonte">{SOURCES.map((s) => <option key={s.v} value={s.v}>{s.l}</option>)}</select>
          <button className="btn sm primary" disabled={!txt.trim() || !!busy} onClick={() => run('a', async () => onSaved(await post(`/reports/${rep.id}/analysis/answer`, { question_id: q.id, question: q.question, answer: txt, target_field: q.target_field, source: src })), 'Resposta registrada.')}>{answered ? 'Atualizar resposta' : 'Registrar resposta'}</button>
          {answered && <small style={{ color: 'var(--ok)' }}>✓ respondida</small>}
        </div>
      </>}
    </div>
  );
}
