// Etapa "Documentos" do relatório consolidado: envio, leitura inteligente de cada documento e consolidação.
import { useEffect, useRef, useState } from 'react';
import { FileUp, FolderPlus, FileText, Loader2, AlertTriangle, CheckCircle2, RefreshCw, Trash2, Eye, Layers, ScanText, ArrowRight, Info, GitMerge, Copy, Puzzle, ListChecks, CalendarClock, HelpCircle, UserCheck, Lightbulb } from 'lucide-react';
import { Link } from 'react-router-dom';
import { get, post, put, del, uploadMany, download, fmtDate, fmtDateTime } from '../api.js';
import { Modal, Empty, Spinner, Field, useAction, useConfirm, useToast } from '../ui.jsx';

const ACCEPT = '.pdf,.docx,.doc,.odt,.rtf,.txt,.png,.jpg,.jpeg,.webp,.tif,.tiff,.heic,.bmp';
const METHOD = { texto: 'texto do arquivo', ocr: 'leitura de imagem (OCR)', ia_transcricao: 'transcrição pela IA' };
const STATUS = { consistente: ['aprovado', 'consistente'], evolucao: ['pri', 'evolução no tempo'], divergente: ['err', 'divergente'], documento_unico: ['', 'um documento'] };

export default function SourcesPanel({ rep, reload, locked, onNext }) {
  const [sources, setSources] = useState(rep.sources || []);
  const [stale, setStale] = useState(!!rep.consolidation_stale);
  const [cons, setCons] = useState(rep.consolidation || null);
  const [fill, setFill] = useState(rep.patient_fill || null);
  const [vision, setVision] = useState(false);
  const [drag, setDrag] = useState(false);
  const [view, setView] = useState(null);
  const [addExisting, setAddExisting] = useState(false);
  const [busy, run] = useAction();
  const toast = useToast();
  const confirm = useConfirm();
  const input = useRef(null);

  const load = () => get(`/reports/${rep.id}/sources`).then((r) => { setSources(r.sources); setStale(r.stale); setFill(r.patient_fill); }).catch(() => {});
  useEffect(() => { setCons(rep.consolidation || null); }, [rep.consolidation]);
  useEffect(() => {
    if (!sources.some((s) => s.status === 'processando')) return undefined;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [sources]); // eslint-disable-line

  const send = (list) => run('up', async () => {
    const arr = [...list];
    if (!arr.length) return;
    const r = await uploadMany(`/reports/${rep.id}/sources`, arr, { allowVision: vision ? 'true' : '' });
    r.filter((x) => x.error).forEach((x) => toast(`${x.filename}: ${x.error}`, 'err'));
    const sk = r.filter((x) => x.skipped);
    if (sk.length) toast(`${sk.length} arquivo(s) já estavam entre os documentos e não foram duplicados.`);
    if (input.current) input.current.value = '';
    await load();
  });
  const remove = async (s) => {
    const ans = await confirm({ title: 'Remover documento', message: `"${s.title || s.filename}" deixará de ser usado neste relatório. O arquivo original continua nos documentos do prontuário.`, confirmLabel: 'Remover' });
    if (!ans) return;
    run(`rm${s.id}`, async () => { await del(`/reports/${rep.id}/sources/${s.id}`, { remove_original: false }); await load(); }, 'Documento removido do relatório.');
  };
  const removeWrong = async (s) => {
    const typed = await confirm({ title: 'Documento de outra criança', danger: true, confirmLabel: 'Remover e apagar', typeToConfirm: 'REMOVER', message: `"${s.title || s.filename}" será retirado do relatório e o arquivo original será apagado do prontuário desta criança.` });
    if (!typed) return;
    run(`rm${s.id}`, async () => { await del(`/reports/${rep.id}/sources/${s.id}`, { remove_original: true }); await load(); }, 'Documento removido e apagado do prontuário.');
  };
  const retry = (s, allowVision) => run(`rt${s.id}`, async () => { await post(`/reports/${rep.id}/sources/${s.id}/retry`, { allowVision }); await load(); });
  const consolidate = () => run('cons', async () => {
    const r = await post(`/reports/${rep.id}/consolidate`);
    setCons(r.consolidation); setStale(false); reload?.();
  }, 'Informações consolidadas.');

  const reading = sources.some((s) => s.status === 'processando');
  const okCount = sources.filter((s) => s.status === 'lido').length;
  const errCount = sources.filter((s) => s.status === 'erro').length;

  return (
    <div className="stack">
      <ol className="flow">
        <li className={sources.length ? 'done' : 'on'}><b>1</b>Importar documentos</li>
        <li className={okCount && !reading ? 'done' : sources.length ? 'on' : ''}><b>2</b>Leitura inteligente</li>
        <li className={cons && !stale ? 'done' : okCount && !reading ? 'on' : ''}><b>3</b>Consolidação</li>
        <li><b>4</b>Complementação</li>
        <li><b>5</b>Relatório e auditoria</li>
      </ol>

      {!locked && (
        <div className="grid2" style={{ alignItems: 'stretch' }}>
          <section className={`card dropzone ${drag ? 'over' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); setDrag(false); send(e.dataTransfer.files); }}>
            <FileUp size={32} className="muted" />
            <b>Arraste todos os documentos da criança</b>
            <button className="btn primary" disabled={busy === 'up'} onClick={() => input.current?.click()}>{busy === 'up' ? <Spinner label="Enviando…" /> : <><FileUp size={17} />Escolher arquivos</>}</button>
            <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(e) => send(e.target.files)} />
            <small className="muted">Avaliações, reavaliações, relatórios escolares, laudos — PDF, Word, fotos ou digitalizações · até 30 por vez</small>
          </section>
          <section className="card stack">
            <button className="btn" onClick={() => setAddExisting(true)}><FolderPlus size={17} />Usar documentos já salvos no prontuário</button>
            <label className="check"><input type="checkbox" checked={vision} onChange={(e) => setVision(e.target.checked)} />
              <span><b>Leitura avançada pela IA para fotos ruins</b><br /><small className="muted">Só entra em ação quando a leitura local da imagem sai fraca. A imagem original — com nomes — é enviada ao serviço de IA.</small></span>
            </label>
            <div className="banner"><Info size={18} /><span>Cada documento é lido por inteiro. Toda informação extraída é conferida com o texto original; o que não confere e pontuações que não estão escritas no documento ficam de fora. Nomes e data de nascimento são trocados por marcadores antes de ir para a IA.</span></div>
          </section>
        </div>
      )}

      <section className="card">
        <div className="card-head"><h2>Documentos ({sources.length})</h2>{reading && <Spinner label="Lendo…" />}</div>
        {!sources.length ? <Empty icon={FileText} title="Nenhum documento ainda"><p>Envie todas as avaliações e documentos disponíveis desta criança.</p></Empty> : (
          <div className="list">
            {sources.map((s) => (
              <div key={s.id} className="list-item" style={{ alignItems: 'flex-start' }}>
                {s.status === 'processando' ? <Loader2 size={20} className="muted spin-icon" /> : s.status === 'erro' ? <AlertTriangle size={20} style={{ color: 'var(--err)' }} /> : s.patient_check?.ok === false ? <AlertTriangle size={20} style={{ color: 'var(--warn)' }} /> : <CheckCircle2 size={20} style={{ color: 'var(--ok)' }} />}
                <div className="grow">
                  <div className="title">{s.title || s.filename}</div>
                  <small>{s.status === 'processando' ? 'Lendo o documento por inteiro…' : s.status === 'erro' ? s.error : [s.document_type, s.doc_date ? fmtDate(s.doc_date) : 'sem data', METHOD[s.method] || (s.kind === 'relatorio' ? 'relatório da plataforma' : ''), s.counts && `${s.counts.items} informações · ${s.counts.scores} pontuações · ${s.counts.conclusions} conclusões`, s.coverage != null && `${s.coverage}% do texto aproveitado`].filter(Boolean).join(' · ')}</small>
                  {s.status === 'lido' && s.warnings?.filter((w) => w.level === 'alta').map((w, i) => <div key={i} className="banner warn mt" style={{ padding: '6px 10px' }}><AlertTriangle size={16} /><span>{w.text}</span></div>)}
                  {s.status === 'lido' && !s.doc_date && !locked && <DateFix rep={rep} s={s} onSaved={load} />}
                </div>
                <div className="row nowrap">
                  {s.status === 'lido' && <button className="btn sm" onClick={() => setView(s)}><Eye size={15} /><span className="hide-mobile">Ver leitura</span></button>}
                  {!locked && s.status === 'erro' && <button className="btn sm" disabled={!!busy} onClick={() => retry(s, false)}><RefreshCw size={15} />Ler novamente</button>}
                  {!locked && s.status === 'erro' && s.kind === 'arquivo' && <button className="btn sm hide-mobile" disabled={!!busy} onClick={() => retry(s, true)}><ScanText size={15} />Leitura avançada</button>}
                  {!locked && s.status === 'lido' && s.patient_check?.ok === false && <button className="btn sm danger" onClick={() => removeWrong(s)}>Não é desta criança</button>}
                  {!locked && s.status !== 'processando' && <button className="icon-btn sm" onClick={() => remove(s)} aria-label="Remover do relatório"><Trash2 size={16} /></button>}
                </div>
              </div>
            ))}
          </div>
        )}
        {okCount > 0 && !locked && (
          <div className="row between mt">
            <small className="muted">{errCount ? `${errCount} documento(s) com problema ficarão de fora até serem lidos.` : 'Todos os documentos foram lidos.'}</small>
            <button className="btn ai" disabled={reading || !!busy} onClick={consolidate}>{busy === 'cons' ? <><Spinner />Cruzando as informações…</> : <><GitMerge size={17} />{cons ? 'Consolidar novamente' : 'Consolidar informações'}</>}</button>
          </div>
        )}
      </section>

      {fill && (fill.filled?.length > 0 || fill.conflicts?.length > 0) && <PatientFill rep={rep} fill={fill} setFill={setFill} locked={locked} />}
      {cons && stale && <div className="banner warn"><AlertTriangle size={18} /><span>Os documentos mudaram depois da última consolidação. Consolide novamente antes de gerar o relatório.</span></div>}
      {cons && <ConsolidationView c={cons} onNext={onNext} stale={stale} />}
      {view && <SourceView rep={rep} s={view} onClose={() => setView(null)} />}
      {addExisting && <AddExisting rep={rep} onClose={() => setAddExisting(false)} onDone={() => { setAddExisting(false); load(); }} />}
    </div>
  );
}

function DateFix({ rep, s, onSaved }) {
  const [d, setD] = useState('');
  const [busy, run] = useAction();
  return (
    <div className="row mt" style={{ alignItems: 'center' }}>
      <small className="muted">Data do documento:</small>
      <input className="input" type="date" value={d} onChange={(e) => setD(e.target.value)} style={{ maxWidth: 170, minHeight: 34 }} />
      <button className="btn sm" disabled={!d || !!busy} onClick={() => run('d', async () => { await put(`/reports/${rep.id}/sources/${s.id}`, { doc_date: d }); onSaved(); }, 'Data registrada.')}>Salvar data</button>
    </div>
  );
}

function ConsolidationView({ c, onNext, stale }) {
  const r = c.result || {};
  const docName = (code) => { const m = c.doc_map?.find((x) => x.code === String(code).split('.')[0]); return m ? `${m.title}${m.date ? ` (${fmtDate(m.date)})` : ''}` : code; };
  const Ev = ({ ev }) => (ev?.length ? <small className="muted"> — {[...new Set(ev.map((e) => String(e).split('.')[0]))].map(docName).join('; ')}</small> : null);
  return (
    <section className="card stack">
      <div className="card-head"><h2 className="row"><Layers size={19} />Consolidação</h2><small className="muted">{fmtDateTime(c.at)} · {c.doc_map?.length} documento(s)</small></div>
      {r.overview && <p className="ink2">{r.overview}</p>}
      {c.excluded?.length > 0 && <div className="banner warn"><AlertTriangle size={18} /><span>Ficaram de fora por erro de leitura: {c.excluded.map((e) => e.title).join(', ')}.</span></div>}
      {r.attribution_warnings?.length > 0 && <div className="banner err"><AlertTriangle size={18} /><span>{r.attribution_warnings.join(' ')}</span></div>}
      <div className="grid2" style={{ alignItems: 'start' }}>
        <div className="stack">
          {r.timeline?.length > 0 && <Block icon={CalendarClock} title="Cronologia">{r.timeline.map((t, i) => <li key={i}><b>{t.date || 's/d'}</b> — {t.event}</li>)}</Block>}
          {r.essential?.length > 0 && <Block icon={ListChecks} title="Não pode ficar de fora">{r.essential.map((e, i) => <li key={i}>{e.item}<Ev ev={e.evidence} /></li>)}</Block>}
          {r.gaps?.length > 0 && <Block icon={HelpCircle} title="Sem dados suficientes nos documentos">{r.gaps.map((g, i) => <li key={i}><b>{g.area}:</b> {g.why}</li>)}</Block>}
        </div>
        <div className="stack">
          {r.divergences?.length > 0 && (
            <Block icon={AlertTriangle} title="Divergências entre documentos" tone="warn">
              {r.divergences.map((d, i) => <li key={i}><b>{d.description}:</b> {d.detail}<Ev ev={d.evidence} />{d.question_for_therapist && <div className="muted" style={{ fontSize: 13.5 }}>Pergunta: {d.question_for_therapist}</div>}</li>)}
            </Block>
          )}
          {r.filled_gaps?.length > 0 && <Block icon={Puzzle} title="Em branco num documento, informado em outro">{r.filled_gaps.map((g, i) => <li key={i}><b>{g.topic}:</b> {g.value}<small className="muted"> — em branco em {[...new Set(g.missing_in.map((e) => String(e).split('.')[0]))].map(docName).join('; ')}; informado em {[...new Set(g.provided_by.map((e) => String(e).split('.')[0]))].map(docName).join('; ')}</small></li>)}</Block>}
          {r.clarifications?.length > 0 && <Block icon={Lightbulb} title="Dúvidas esclarecidas por outro documento">{r.clarifications.map((x, i) => <li key={i}><b>{x.doubt}</b> → {x.resolution}<Ev ev={x.clarified_by} /></li>)}</Block>}
          {r.complementary?.length > 0 && <Block icon={Puzzle} title="Informações que se complementam">{r.complementary.map((x, i) => <li key={i}>{x.description}<Ev ev={x.evidence} /></li>)}</Block>}
          {r.repeated?.length > 0 && <Block icon={Copy} title="Repetidas entre documentos">{r.repeated.map((x, i) => <li key={i}>{x.description}<Ev ev={x.evidence} /></li>)}</Block>}
        </div>
      </div>
      {r.themes?.length > 0 && (
        <details>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Síntese por área ({r.themes.length})</summary>
          <div className="list mt">{r.themes.map((t, i) => (
            <div key={i} className="list-item" style={{ alignItems: 'flex-start' }}>
              <div className="grow"><div className="row"><b>{t.domain_label || t.domain}</b><span className={`badge ${STATUS[t.status]?.[0] || ''}`}>{STATUS[t.status]?.[1] || t.status}</span></div>
                <div className="ink2" style={{ fontSize: 14.5 }}>{t.synthesis}{t.chronology && <> <i>Evolução: {t.chronology}</i></>}</div><Ev ev={t.evidence} /></div>
            </div>
          ))}</div>
        </details>
      )}
      <div className="row between">
        <small className="muted">Próximo passo: acrescente o que você sabe e não está nos documentos — e esclareça as divergências.</small>
        <button className="btn primary" disabled={stale} onClick={onNext}>Ir para a complementação<ArrowRight size={17} /></button>
      </div>
    </section>
  );
}

function Block({ icon: Icon, title, children, tone }) {
  return (
    <div className={`cblock ${tone || ''}`}>
      <div className="row nowrap" style={{ marginBottom: 6 }}><Icon size={17} /><b>{title}</b></div>
      <ul>{children}</ul>
    </div>
  );
}

function SourceView({ rep, s, onClose }) {
  const [d, setD] = useState(null);
  const [tab, setTab] = useState('leitura');
  useEffect(() => { get(`/reports/${rep.id}/sources/${s.id}`).then(setD).catch(() => setD({ error: true })); }, [rep.id, s.id]);
  const ex = d?.extraction;
  const groups = {};
  for (const it of ex?.items || []) (groups[it.domain_label || it.domain] ||= []).push(it);
  return (
    <Modal title={s.title || s.filename} onClose={onClose} size="lg" footer={<>{(s.file_id) && <button className="btn" onClick={() => download(`/files/${s.file_id}`).catch(() => {})}>Baixar original</button>}<button className="btn primary" onClick={onClose}>Fechar</button></>}>
      {!d ? <Spinner label="Carregando…" /> : d.error ? <p>Não foi possível abrir a leitura.</p> : (
        <div className="stack">
          <small className="muted">{[ex?.document_type, ex?.author_role, d.doc_date && fmtDate(d.doc_date), METHOD[d.method], d.coverage != null && `${d.coverage}% do texto aproveitado`].filter(Boolean).join(' · ')}</small>
          {d.warnings?.map((w, i) => <div key={i} className={`banner ${w.level === 'alta' ? 'warn' : ''}`}><AlertTriangle size={16} /><span>{w.text}</span></div>)}
          <div className="seg">
            <button className={`chip ${tab === 'leitura' ? 'on' : ''}`} onClick={() => setTab('leitura')}>Informações extraídas</button>
            <button className={`chip ${tab === 'texto' ? 'on' : ''}`} onClick={() => setTab('texto')}>Texto original</button>
          </div>
          {tab === 'texto' ? <ol className="imp-lines" style={{ maxHeight: '60vh', overflow: 'auto' }}>{d.lines.map((l, i) => <li key={i}>{l || '\u00a0'}</li>)}</ol> : (
            <div className="stack">
              {ex?.scores?.length > 0 && <div className="cblock"><b>Pontuações e resultados</b><ul>{ex.scores.map((x, i) => <li key={i} className={x.verified ? '' : 'struck'}>{x.instrument}{x.measure ? ` — ${x.measure}` : ''}: <b>{x.value}</b>{x.classification ? ` (${x.classification})` : ''}{!x.verified && <span className="badge err" style={{ marginLeft: 6 }}>não está no documento — descartada</span>}</li>)}</ul></div>}
              {Object.entries(groups).map(([g, items]) => (
                <div key={g} className="cblock"><b>{g}</b>
                  <ul>{items.map((it, i) => <li key={i} className={it.verified ? '' : 'struck'}>{it.statement}{it.importance === 'essencial' && <span className="badge pri" style={{ marginLeft: 6 }}>essencial</span>}{!it.verified && <span className="badge err" style={{ marginLeft: 6 }}>não confere com o original — fora</span>}
                    {it.verified && <div className="muted" style={{ fontSize: 13 }}>“{it.quote}”</div>}</li>)}</ul>
                </div>
              ))}
              {ex?.conclusions?.length > 0 && <div className="cblock"><b>Conclusões do profissional</b><ul>{ex.conclusions.map((x, i) => <li key={i}>{x.quote || x.text}</li>)}</ul></div>}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function AddExisting({ rep, onClose, onDone }) {
  const [av, setAv] = useState(null);
  const [sel, setSel] = useState({ f: [], r: [] });
  const [busy, run] = useAction();
  useEffect(() => { get(`/reports/${rep.id}/sources-available`).then(setAv).catch(() => setAv({ files: [], reports: [] })); }, [rep.id]);
  const tog = (k, id) => setSel((s) => ({ ...s, [k]: s[k].includes(id) ? s[k].filter((x) => x !== id) : [...s[k], id] }));
  const n = sel.f.length + sel.r.length;
  return (
    <Modal title="Documentos já salvos no prontuário" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancelar</button>
      <button className="btn primary" disabled={!n || !!busy} onClick={() => run('a', async () => { await post(`/reports/${rep.id}/sources/existing`, { patient_file_ids: sel.f, report_ids: sel.r }); onDone(); }, `${n} documento(s) adicionado(s).`)}>Adicionar {n || ''}</button></>}>
      {!av ? <Spinner label="Carregando…" /> : (!av.files.length && !av.reports.length) ? <p className="muted">Não há outros documentos salvos para esta criança.</p> : (
        <div className="stack">
          {av.reports.length > 0 && <><b>Relatórios e avaliações da plataforma</b>{av.reports.map((x) => <label key={x.id} className="check"><input type="checkbox" checked={sel.r.includes(x.id)} onChange={() => tog('r', x.id)} /><span>{x.kind_label} de {fmtDate(x.assessment_date)}{x.imported ? ' · importada' : ''}<br /><small className="muted">{x.title}</small></span></label>)}</>}
          {av.files.length > 0 && <><b className="mt">Arquivos anexados</b>{av.files.map((x) => <label key={x.id} className="check"><input type="checkbox" checked={sel.f.includes(x.id)} onChange={() => tog('f', x.id)} /><span>{x.title}<br /><small className="muted">{[x.filename, x.doc_date && fmtDate(x.doc_date)].filter(Boolean).join(' · ')}</small></span></label>)}</>}
        </div>
      )}
    </Modal>
  );
}

// Dados da criança cruzados entre os documentos (completam o cadastro, que alimenta a identificação do relatório).
function PatientFill({ rep, fill, setFill, locked }) {
  const [busy, run] = useAction();
  const choose = (field, value, keep = false) => run(`${field}${value}`, async () => { const r = await post(`/reports/${rep.id}/patient-fill`, { field, value, keep }); setFill(r.patient_fill); }, keep ? 'Cadastro mantido.' : 'Cadastro atualizado.');
  return (
    <section className="card stack">
      <div className="card-head"><h2 className="row"><UserCheck size={19} />Dados da criança encontrados nos documentos</h2><Link className="btn sm" to={`/pacientes/${rep.patient_id}`}>Ver cadastro</Link></div>
      <small className="muted">Quando um documento deixa um dado em branco e outro o informa, o cadastro é completado automaticamente — a identificação do relatório usa o cadastro. Nada que já estava preenchido é substituído sem a sua escolha.</small>
      {fill.conflicts?.map((c) => (
        <div key={c.field} className="cblock warn">
          <b>{c.label}: os documentos trazem valores diferentes</b>
          <ul>{c.options.map((o) => (
            <li key={o.value} className="row" style={{ justifyContent: 'space-between' }}>
              <span><b>{o.value}</b> <small className="muted">— {o.from.join(', ')}</small></span>
              {!locked && (o.from.includes('cadastro atual')
                ? <button className="btn sm ghost" disabled={!!busy} onClick={() => choose(c.field, o.value, true)}>Manter</button>
                : <button className="btn sm" disabled={!!busy} onClick={() => choose(c.field, o.value)}>Usar este</button>)}
            </li>
          ))}</ul>
        </div>
      ))}
      {fill.filled?.length > 0 && <div className="cblock"><b>Completado automaticamente</b><ul>{fill.filled.map((f, i) => <li key={i}>{f.label}: <b>{f.value}</b> <small className="muted">— {f.chosen ? 'escolhido por você, ' : ''}de {f.from.join(', ')}{f.clarifies ? `; esclarece ${f.clarifies}` : ''}</small></li>)}</ul></div>}
    </section>
  );
}
