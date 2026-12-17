import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { FileUp, FileText, ShieldCheck, AlertTriangle, Info, CheckCircle2, RefreshCw, Trash2, ChevronDown, ChevronRight, Undo2, Plus, Eye, ScanText, UserPlus, Users, Copy, Loader2, ArrowLeft } from 'lucide-react';
import { get, post, uploadMany, download, fmtDate, fmtDateTime } from '../api.js';
import { REPORT_KINDS, kindLabel } from '@shared/schema.js';
import { Modal, Field, Empty, Skeleton, AutoTextarea, Spinner, useAction, useConfirm, useToast, useDebounced } from '../ui.jsx';
import ConsolidatedFromFiles from '../components/ConsolidatedFromFiles.jsx';
import { OfficialDocs } from './Forms.jsx';

const ACCEPT = '.pdf,.docx,.doc,.odt,.rtf,.txt,.png,.jpg,.jpeg,.webp,.tif,.tiff,.heic,.bmp';
const STATUS = { processando: 'Lendo o documento…', revisao: 'Aguardando sua revisão', concluido: 'Importada', erro: 'Não foi possível ler' };
const METHOD = { texto: 'texto do arquivo', ocr: 'leitura de imagem (OCR)', ia_transcricao: 'transcrição pela IA' };

export default function Imports() {
  const { id } = useParams();
  return id ? <ImportReview id={id} /> : <ImportList />;
}

// ======================= Envio e fila =======================
function ImportList() {
  const [params] = useSearchParams();
  const [list, setList] = useState(null);
  const [patients, setPatients] = useState([]);
  const [patientId, setPatientId] = useState(params.get('crianca') || '');
  const [vision, setVision] = useState(false);
  const [drag, setDrag] = useState(false);
  const [cons, setCons] = useState(false);
  const [tab, setTab] = useState(() => (location.hash === '#oficiais' ? 'oficiais' : 'avaliacoes'));
  useEffect(() => { history.replaceState(null, '', tab === 'oficiais' ? '#oficiais' : location.pathname + location.search); }, [tab]);
  const [busy, run] = useAction();
  const toast = useToast();
  const confirm = useConfirm();
  const input = useRef(null);
  const load = () => get('/imports').then(setList).catch((e) => { setList([]); toast(e, 'err'); });
  useEffect(() => { load(); get('/patients?status=todos').then(setPatients).catch(() => {}); }, []); // eslint-disable-line
  // Atualiza sozinho enquanto houver arquivos sendo lidos.
  useEffect(() => {
    if (!list?.some((i) => i.status === 'processando')) return undefined;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [list]); // eslint-disable-line

  const send = (files) => run('up', async () => {
    const arr = [...files];
    if (!arr.length) return;
    const r = await uploadMany('/imports', arr, { patient_id: patientId, allowVision: vision ? 'true' : '' });
    const bad = r.filter((x) => x.error);
    const reused = r.filter((x) => x.reused);
    bad.forEach((b) => toast(`${b.filename}: ${b.error}`, 'err'));
    if (reused.length) toast(`${reused.length} arquivo(s) já estavam na fila e não foram duplicados.`);
    const okN = r.length - bad.length - reused.length;
    if (okN) toast(`${okN} arquivo(s) enviado(s). A leitura leva de alguns segundos a poucos minutos.`);
    if (input.current) input.current.value = '';
    await load();
  });

  const groups = useMemo(() => {
    const g = { revisao: [], processando: [], erro: [], concluido: [] };
    for (const i of list || []) g[i.status]?.push(i);
    return g;
  }, [list]);

  const discard = async (i) => {
    if (!(await confirm({ title: 'Descartar importação', message: `O arquivo "${i.filename}" será removido do servidor. Nada foi salvo em prontuários.`, danger: true, confirmLabel: 'Descartar' }))) return;
    run(`d${i.id}`, async () => { await post(`/imports/${i.id}/discard`); await load(); }, 'Importação descartada.');
  };
  const retry = (i, allowVision) => run(`r${i.id}`, async () => { await post(`/imports/${i.id}/reprocess`, { allowVision }); await load(); });

  return (
    <>
      <div className="page-head">
        <div><h1>Importar avaliações</h1><p>Traga avaliações que você já realizou (PDF, Word, fotos ou digitalizações), inclusive os questionários antigos preenchidos no próprio formulário: as respostas marcadas nos campos são lidas e ligadas a cada pergunta. Você revisa tudo antes de salvar, e o que for salvo entra no relatório final da criança.</p></div>
      </div>
      <div className="tabs" role="tablist">
        <button role="tab" className={`tab ${tab === 'avaliacoes' ? 'on' : ''}`} aria-selected={tab === 'avaliacoes'} onClick={() => setTab('avaliacoes')}><FileUp size={17} />Avaliações de pacientes</button>
        <button role="tab" className={`tab ${tab === 'oficiais' ? 'on' : ''}`} aria-selected={tab === 'oficiais'} onClick={() => setTab('oficiais')}><ShieldCheck size={17} />Documentos oficiais</button>
      </div>
      {tab === 'oficiais' ? <OfficialDocs /> : <>
      <div className="banner ai stack-sm" style={{ marginBottom: 16, alignItems: 'center' }}>
        <span style={{ flex: 1 }}><b>Quer um único relatório com todos os documentos de uma criança?</b> Use o relatório final: a criança é identificada pelos documentos e, se ainda não tiver cadastro, é cadastrada automaticamente.</span>
        <button className="btn primary sm" onClick={() => setCons(true)}>Relatório final da criança</button>
      </div>
      {cons && <ConsolidatedFromFiles onClose={() => setCons(false)} />}
      <div className="grid2 imp-top" style={{ alignItems: 'start' }}>
        <section className={`card dropzone ${drag ? 'over' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); send(e.dataTransfer.files); }}>
          <FileUp size={36} className="muted" />
          <b>Arraste os arquivos para cá</b>
          <small className="muted">ou</small>
          <button className="btn primary" disabled={busy === 'up'} onClick={() => input.current?.click()}>{busy === 'up' ? <Spinner label="Enviando…" /> : <><FileUp size={17} />Escolher arquivos</>}</button>
          <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(e) => send(e.target.files)} />
          <small className="muted">PDF, Word (.docx e .doc), ODT, RTF, TXT, JPG, PNG, WEBP ou TIFF · até 20 arquivos por vez</small>
        </section>
        <section className="card stack">
          <h2>Opções do envio</h2>
          <Field label="Criança" hint="Deixe em “Identificar automaticamente” para a plataforma reconhecer pelo nome e pela data de nascimento escritos no documento.">
            <select className="input" value={patientId} onChange={(e) => setPatientId(e.target.value)}>
              <option value="">Identificar automaticamente</option>
              {patients.map((p) => <option key={p.id} value={p.id}>{p.name || p.identifier}{p.status === 'arquivado' ? ' (arquivado)' : ''}</option>)}
            </select>
          </Field>
          <label className="check"><input type="checkbox" checked={vision} onChange={(e) => setVision(e.target.checked)} />
            <span><b>Leitura avançada pela IA para fotos ruins</b><br /><small className="muted">Só é usada se a leitura local da imagem sair fraca. A imagem original — com nomes — é enviada ao serviço de IA para transcrição. Sem esta opção, imagens são lidas apenas no servidor.</small></span>
          </label>
          <div className="banner"><Info size={18} /><span>Nomes e data de nascimento são lidos no servidor e trocados por marcadores antes de o texto ir para a IA. O conteúdo de cada seção é copiado do original, sem reescrita.</span></div>
        </section>
      </div>

      {!list ? <div className="card mt"><Skeleton /></div> : !list.length ? (
        <div className="card mt"><Empty icon={FileText} title="Nenhuma importação ainda"><p>Os arquivos enviados aparecem aqui para revisão.</p></Empty></div>
      ) : (
        <div className="stack mt">
          {[['revisao', 'Aguardando revisão'], ['processando', 'Em leitura'], ['erro', 'Com problema'], ['concluido', 'Importadas']].map(([k, label]) => groups[k].length > 0 && (
            <section key={k} className="card">
              <h2>{label} <span className="count">{groups[k].length}</span></h2>
              <div className="list mt">
                {groups[k].map((i) => (
                  <div key={i.id} className="list-item">
                    {i.status === 'processando' ? <Loader2 size={20} className="muted spin-icon" /> : i.status === 'erro' ? <AlertTriangle size={20} style={{ color: 'var(--err)' }} /> : i.status === 'concluido' ? <CheckCircle2 size={20} style={{ color: 'var(--ok)' }} /> : <FileText size={20} className="muted" />}
                    <div className="grow">
                      <div className="title">{i.filename}</div>
                      <small>{i.status === 'erro' ? i.error : [i.patient_name || (i.status === 'revisao' ? 'criança não identificada' : ''), i.kind && kindLabel(i.kind), i.assessment_date && fmtDate(i.assessment_date), `enviado ${fmtDateTime(i.created_at)}`].filter(Boolean).join(' · ')}</small>
                    </div>
                    {i.status === 'revisao' && i.duplicates > 0 && <span className="badge err">possível duplicidade</span>}
                    {i.status === 'revisao' && i.warnings > 0 && <span className="badge rascunho hide-mobile">{i.warnings} ponto(s) a conferir</span>}
                    {i.status === 'revisao' && <Link className="btn sm primary" to={`/importar/${i.id}`}>Revisar</Link>}
                    {i.status === 'concluido' && i.report_id && <Link className="btn sm" to={`/relatorios/${i.report_id}`}>Abrir relatório</Link>}
                    {i.status === 'erro' && <>
                      <button className="btn sm" disabled={!!busy} onClick={() => retry(i, false)}><RefreshCw size={15} />Tentar de novo</button>
                      <button className="btn sm hide-mobile" disabled={!!busy} onClick={() => retry(i, true)} title="Envia a imagem ao serviço de IA para transcrição"><ScanText size={15} />Leitura avançada</button>
                    </>}
                    {(i.status !== 'concluido' || !i.report_id) && i.status !== 'processando' && <button className="icon-btn sm" onClick={() => discard(i)} aria-label="Descartar"><Trash2 size={16} /></button>}
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
      </>}
    </>
  );
}

// ======================= Revisão =======================
function Conf({ c }) {
  if (!c) return null;
  const cls = c === 'alta' || c === 'escolhida' ? 'aprovado' : c === 'média' || c === 'nova' ? 'rascunho' : 'err';
  const label = c === 'escolhida' ? 'escolhida por você' : c === 'nova' ? 'cadastro novo' : `confiança ${c}`;
  return <span className={`badge ${cls}`}>{label}</span>;
}

function ImportReview({ id }) {
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const [imp, setImp] = useState(null);
  const [err, setErr] = useState(null);
  const [patients, setPatients] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [f, setF] = useState(null);
  const [dups, setDups] = useState([]);
  const [view, setView] = useState('imagem');
  const [pages, setPages] = useState(null);
  const [focusLines, setFocusLines] = useState(null);
  const [dupModal, setDupModal] = useState(null);
  const [busy, run] = useAction();

  useEffect(() => {
    let stop = false;
    const tick = () => get(`/imports/${id}`).then((r) => {
      if (stop) return;
      setImp(r);
      if (r.status === 'processando') setTimeout(tick, 1500);
    }).catch(setErr);
    tick();
    get('/patients?status=todos').then(setPatients).catch(() => {});
    get('/templates').then((t) => setTemplates(t.filter((x) => x.status === 'pronto'))).catch(() => {});
    return () => { stop = true; };
  }, [id]);

  // Estado editável inicial a partir da proposta.
  useEffect(() => {
    if (!imp?.proposal || f) return;
    const p = imp.proposal;
    setF({
      patientMode: p.patient.mode === 'new' ? 'new' : 'existing',
      patientId: p.patient.id || '',
      newPatient: { name: p.patient.mode === 'new' ? p.patient.name : '', birthDate: p.patient.birthDate || '', guardians: p.patient.guardians || [], sex: p.patient.sex || '', school: p.patient.school || '', diagnosis: p.patient.diagnosis || '', startDate: p.patient.startDate || '', frequency: p.patient.frequency || '' },
      kind: p.kind, assessment_date: p.assessment_date || '', template_id: p.template_id || '', title: p.title || '',
      sections: p.sections.map((s) => ({ ...s, original: s.content, open: false })),
      leftovers: p.leftovers.map((l) => ({ ...l, added: false })),
      fields: p.fields.map((x) => ({ ...x })),
      instruments: p.instruments || [],
      approve: true,
    });
    setDups(imp.duplicates || []);
  }, [imp]); // eslint-disable-line

  useEffect(() => {
    if (!imp || imp.status !== 'revisao' || view !== 'imagem' || pages) return;
    get(`/imports/${id}/preview`).then((r) => setPages(r.pages)).catch(() => { setPages([]); setView('texto'); });
  }, [imp, view]); // eslint-disable-line

  const [recheck] = useDebounced((body) => post(`/imports/${id}/check`, body).then((r) => setDups(r.duplicates)).catch(() => {}), 500);
  useEffect(() => {
    if (!f || imp?.status !== 'revisao') return;
    recheck({ patient_id: f.patientMode === 'existing' ? f.patientId || null : null, kind: f.kind, assessment_date: f.assessment_date });
  }, [f?.patientMode, f?.patientId, f?.kind, f?.assessment_date]); // eslint-disable-line

  if (err) return <div className="card"><h2>Importação não encontrada</h2><p className="ink2">{err.message}</p><Link className="btn mt" to="/importar">Voltar</Link></div>;
  if (!imp) return <div className="card"><Skeleton lines={6} /></div>;
  if (imp.status === 'processando') return <div className="card stack"><Spinner label={`Lendo "${imp.filename}"… isso leva de alguns segundos a poucos minutos.`} /><Link to="/importar">Voltar para a lista</Link></div>;
  if (imp.status === 'erro') return <div className="card stack"><h2>Não foi possível ler “{imp.filename}”</h2><p className="ink2">{imp.error}</p><Link className="btn" to="/importar">Voltar</Link></div>;
  if (imp.status === 'concluido') return <div className="card stack"><h2>Importação concluída</h2><p className="ink2">Este documento já foi salvo no prontuário.</p>{imp.report_id && <Link className="btn primary" to={`/relatorios/${imp.report_id}`}>Abrir relatório</Link>}</div>;
  if (!f) return <div className="card"><Skeleton lines={6} /></div>;

  const p = imp.proposal;
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const setSec = (i, patch) => setF((x) => ({ ...x, sections: x.sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const setField = (i, patch) => setF((x) => ({ ...x, fields: x.fields.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const tpl = templates.find((t) => t.id === f.template_id);
  const tplSections = tpl?.structure?.sections || [];
  const warnings = p.warnings || [];
  const high = warnings.filter((w) => w.level === 'alta');
  const missing = [
    !f.assessment_date && 'data da avaliação',
    f.patientMode === 'existing' && !f.patientId && 'criança',
    f.patientMode === 'new' && !f.newPatient.name.trim() && 'nome da criança',
    !f.sections.some((s) => s.include && s.content.trim()) && 'ao menos uma seção',
  ].filter(Boolean);

  const save = (force = false) => run('save', async () => {
    const body = {
      patient: f.patientMode === 'existing' ? { mode: 'existing', id: f.patientId } : { mode: 'new', data: { name: f.newPatient.name.trim(), birthDate: f.newPatient.birthDate || '', sex: f.newPatient.sex || '', school: f.newPatient.school || '', diagnosis: f.newPatient.diagnosis || '', diagnosisSource: f.newPatient.diagnosis ? 'informado no documento importado' : '', startDate: f.newPatient.startDate || '', frequency: f.newPatient.frequency || '', guardians: f.newPatient.guardians.filter((g) => g.name?.trim()).map((g) => ({ name: g.name, relation: g.relation || '', phone: g.phone || '', email: '' })) } },
      kind: f.kind, assessment_date: f.assessment_date, template_id: f.template_id || null, title: f.title,
      sections: f.sections.map(({ key, title, type, content, include }) => ({ key, title, type, content, include })),
      fields: f.fields.filter((x) => x.include && x.value?.trim()).map((x) => ({ field_key: x.field_key, value: x.value })),
      instruments: f.instruments, approve: f.approve, force,
    };
    try {
      const r = await post(`/imports/${id}/confirm`, body);
      toast(`${r.new_patient ? 'Cadastro criado e avaliação importada.' : 'Avaliação importada.'} Ela foi incluída no relatório final da criança${r.final_reopened ? ' (que foi reaberto; a versão aprovada está no histórico)' : ''}.`);
      nav(r.final_report_id ? `/relatorios/${r.final_report_id}` : `/relatorios/${r.report_id}`);
    } catch (e) {
      if (e.status === 409 && e.data?.duplicates) { setDupModal(e.data.duplicates); return; }
      throw e;
    }
  });
  const discard = async () => {
    if (!(await confirm({ title: 'Descartar importação', message: 'O arquivo será removido do servidor. Nada foi salvo em prontuários.', danger: true, confirmLabel: 'Descartar' }))) return;
    run('discard', async () => { await post(`/imports/${id}/discard`); nav('/importar'); }, 'Importação descartada.');
  };
  const addLeftover = (li) => setF((x) => {
    const l = x.leftovers[li];
    const key = `trecho_${l.lines[0]}`;
    const idx = x.sections.findIndex((s) => s.lines && s.lines[0] > l.lines[0]);
    const sec = { key, title: 'Trecho adicional', type: 'texto', content: l.text, original: l.text, include: true, open: true, confidence: 'baixa', lines: l.lines, template_section_key: '' };
    const sections = [...x.sections];
    sections.splice(idx < 0 ? sections.length : idx, 0, sec);
    return { ...x, sections, leftovers: x.leftovers.map((y, j) => (j === li ? { ...y, added: true } : y)) };
  });

  return (
    <>
      <div className="page-head">
        <div>
          <Link to="/importar" className="row nowrap muted" style={{ textDecoration: 'none', fontSize: 14 }}><ArrowLeft size={15} />Importações</Link>
          <h1>Revisar importação</h1>
          <p>{imp.filename} · lido por {METHOD[imp.method] || 'texto'}{imp.ocrConfidence != null ? ` (${imp.ocrConfidence}% de confiança)` : ''}{imp.ai_used ? ' · estrutura reconhecida pela IA' : ''}</p>
        </div>
      </div>

      <div className="imp-review">
        {/* ---------- original ---------- */}
        <section className="card imp-original">
          <div className="row between">
            <h2>Documento original</h2>
            <div className="seg">
              <button className={`chip ${view === 'imagem' ? 'on' : ''}`} onClick={() => setView('imagem')}><Eye size={14} />Páginas</button>
              <button className={`chip ${view === 'texto' ? 'on' : ''}`} onClick={() => setView('texto')}><ScanText size={14} />Texto lido</button>
            </div>
          </div>
          <div className="imp-scroll mt">
            {view === 'imagem' ? (pages == null ? <Spinner label="Gerando a prévia…" /> : pages.length ? <div className="pages">{pages.map((src, i) => <img key={i} src={src} alt={`Página ${i + 1}`} />)}</div> : <p className="muted">Prévia indisponível para este formato. Veja o texto lido.</p>)
              : <ol className="imp-lines">{imp.lines.map((l, i) => <li key={i} className={focusLines && i + 1 >= focusLines[0] && i + 1 <= focusLines[1] ? 'hl' : ''} ref={focusLines && i + 1 === focusLines[0] ? (el) => el?.scrollIntoView({ block: 'center', behavior: 'smooth' }) : undefined}>{l || '\u00a0'}</li>)}</ol>}
          </div>
          {imp.file_id && <button className="btn sm mt" onClick={() => run('dl', () => download(`/files/${imp.file_id}`))}>Baixar o arquivo original</button>}
        </section>

        {/* ---------- dados identificados ---------- */}
        <div className="stack">
          {(dups.length > 0 || high.length > 0 || warnings.length > 0) && (
            <section className="card stack">
              <h2>Pontos para conferir</h2>
              {dups.map((d, i) => (
                <div key={`d${i}`} className="banner err"><Copy size={18} /><span><b>Possível duplicidade:</b> {d.text} {d.report_id && <Link to={`/relatorios/${d.report_id}`} target="_blank">Ver relatório existente</Link>}</span></div>
              ))}
              {warnings.map((w, i) => (
                <div key={i} className={`banner ${w.level === 'alta' ? 'warn' : ''}`}>{w.level === 'info' ? <Info size={18} /> : <AlertTriangle size={18} />}<span>{w.text}</span></div>
              ))}
            </section>
          )}

          <section className="card stack">
            <div className="row between"><h2>Criança</h2><Conf c={f.patientMode === 'existing' && f.patientId === p.patient.id ? p.patient.confidence : f.patientMode === 'new' ? 'nova' : null} /></div>
            <div className="seg">
              <button className={`chip ${f.patientMode === 'existing' ? 'on' : ''}`} onClick={() => set('patientMode', 'existing')}><Users size={14} />Criança cadastrada</button>
              <button className={`chip ${f.patientMode === 'new' ? 'on' : ''}`} onClick={() => set('patientMode', 'new')}><UserPlus size={14} />Novo cadastro</button>
            </div>
            {f.patientMode === 'existing' ? (
              <>
                <Field label="Criança">
                  <select className="input" value={f.patientId} onChange={(e) => set('patientId', e.target.value)}>
                    <option value="">Escolha…</option>
                    {imp.matches.length > 0 && <optgroup label="Compatíveis com o documento">{imp.matches.map((m) => <option key={m.id} value={m.id}>{m.name}{m.birthDate ? ` · nasc. ${fmtDate(m.birthDate)}` : ''}</option>)}</optgroup>}
                    <optgroup label="Todas">{patients.map((x) => <option key={x.id} value={x.id}>{x.name || x.identifier}</option>)}</optgroup>
                  </select>
                </Field>
                {f.patientId === p.patient.id && p.patient.reasons?.length > 0 && <small className="muted">Identificada por: {p.patient.reasons.join(', ')}.</small>}
                {imp.local?.childName && <small className="muted">No documento: “{imp.local.childName}”{imp.local.birthDate ? `, nascimento ${fmtDate(imp.local.birthDate.iso)}` : ''}.</small>}
              </>
            ) : (
              <div className="stack">
                <div className="grid2">
                  <Field label="Nome da criança"><input className="input" value={f.newPatient.name} onChange={(e) => set('newPatient', { ...f.newPatient, name: e.target.value })} /></Field>
                  <Field label="Data de nascimento"><input className="input" type="date" value={f.newPatient.birthDate} onChange={(e) => set('newPatient', { ...f.newPatient, birthDate: e.target.value })} /></Field>
                </div>
                {f.newPatient.guardians.map((g, gi) => (
                  <div key={gi} className="grid2">
                    <Field label={`Responsável ${gi + 1}`}><input className="input" value={g.name} onChange={(e) => set('newPatient', { ...f.newPatient, guardians: f.newPatient.guardians.map((x, j) => (j === gi ? { ...x, name: e.target.value } : x)) })} /></Field>
                    <Field label="Relação"><input className="input" value={g.relation} onChange={(e) => set('newPatient', { ...f.newPatient, guardians: f.newPatient.guardians.map((x, j) => (j === gi ? { ...x, relation: e.target.value } : x)) })} /></Field>
                  </div>
                ))}
                <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => set('newPatient', { ...f.newPatient, guardians: [...f.newPatient.guardians, { name: '', relation: '' }] })}><Plus size={15} />Responsável</button>
                <div className="grid2">
                  <Field label="Escola"><input className="input" value={f.newPatient.school} onChange={(e) => set('newPatient', { ...f.newPatient, school: e.target.value })} /></Field>
                  <Field label="Sexo"><input className="input" value={f.newPatient.sex} onChange={(e) => set('newPatient', { ...f.newPatient, sex: e.target.value })} /></Field>
                </div>
                <Field label="Diagnóstico informado"><input className="input" value={f.newPatient.diagnosis} onChange={(e) => set('newPatient', { ...f.newPatient, diagnosis: e.target.value })} /></Field>
                <small className="muted">Dados lidos no documento. O restante pode ser completado depois, no prontuário.</small>
              </div>
            )}
          </section>

          <section className="card stack">
            <h2>Documento</h2>
            <div className="grid2">
              <Field label="Tipo" extra={<> <Conf c={f.kind === p.kind ? p.kind_confidence : null} /></>}>
                <select className="input" value={f.kind} onChange={(e) => set('kind', e.target.value)}>{REPORT_KINDS.map((k) => <option key={k.v} value={k.v}>{k.l}</option>)}</select>
              </Field>
              <Field label="Data da avaliação" extra={<> <Conf c={f.assessment_date && f.assessment_date === p.assessment_date ? p.date_confidence : null} /></>} hint={p.date_evidence && f.assessment_date === p.assessment_date ? `No documento: “${p.date_evidence.slice(0, 90)}”` : !f.assessment_date ? 'Obrigatória — não encontrada no documento.' : undefined}>
                <input className={`input ${!f.assessment_date ? 'invalid' : ''}`} type="date" value={f.assessment_date} onChange={(e) => set('assessment_date', e.target.value)} />
              </Field>
            </div>
            <Field label="Modelo de relatório" hint={p.template_id && f.template_id === p.template_id ? `Reconhecido automaticamente (confiança ${p.template_confidence}).` : 'Usado na exportação e para alinhar as seções.'}>
              <select className="input" value={f.template_id} onChange={(e) => set('template_id', e.target.value)}>
                <option value="">Nenhum (manter seções do original)</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name} · {kindLabel(t.kind)}</option>)}
              </select>
            </Field>
            <Field label="Título"><input className="input" value={f.title} onChange={(e) => set('title', e.target.value)} placeholder="Como consta no documento" /></Field>
            <label className="check"><input type="checkbox" checked={f.approve} onChange={(e) => set('approve', e.target.checked)} />
              <span>Registrar como documento finalizado (aprovado)<br /><small className="muted">Avaliações já entregues entram como aprovadas e passam a servir de referência para reavaliações e comparações.</small></span>
            </label>
          </section>

          <section className="card stack">
            <div className="row between"><h2>Seções ({f.sections.filter((s) => s.include).length})</h2><small className="muted">Texto copiado do original</small></div>
            {f.sections.map((s, i) => {
              const edited = s.content !== s.original;
              const mapped = tplSections.find((t) => t.key === s.template_section_key);
              return (
                <div key={s.key} className={`imp-sec ${s.include ? '' : 'off'}`}>
                  <div className="row nowrap">
                    <input type="checkbox" checked={s.include} onChange={(e) => setSec(i, { include: e.target.checked })} aria-label={`Incluir ${s.title}`} />
                    <button className="imp-sec-head" onClick={() => { setSec(i, { open: !s.open }); if (s.lines) { setFocusLines(s.lines); } }}>
                      {s.open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                      <b>{s.title}</b>
                    </button>
                    {edited && <span className="badge rascunho">editado</span>}
                    {s.type === 'identificacao' && <span className="badge hide-mobile">identificação</span>}
                    {s.type === 'assinatura' && <span className="badge hide-mobile">assinatura</span>}
                    {mapped && <span className="badge pri hide-mobile">modelo: {mapped.title}</span>}
                  </div>
                  {!s.open && <div className="imp-sec-preview muted">{s.content.slice(0, 180)}{s.content.length > 180 ? '…' : ''}</div>}
                  {s.open && (
                    <div className="stack mt">
                      <div className="grid2">
                        <Field label="Título da seção"><input className="input" value={s.title} onChange={(e) => setSec(i, { title: e.target.value })} /></Field>
                        <Field label="Tipo">
                          <select className="input" value={s.type} onChange={(e) => setSec(i, { type: e.target.value })}>
                            <option value="texto">Texto</option><option value="identificacao">Identificação</option><option value="objetivos">Objetivos</option><option value="assinatura">Assinatura / fechamento</option>
                          </select>
                        </Field>
                      </div>
                      {tplSections.length > 0 && (
                        <Field label="Seção equivalente no modelo">
                          <select className="input" value={s.template_section_key || ''} onChange={(e) => setSec(i, { template_section_key: e.target.value })}>
                            <option value="">Nenhuma (seção própria)</option>
                            {tplSections.map((t) => <option key={t.key} value={t.key}>{t.title}</option>)}
                          </select>
                        </Field>
                      )}
                      <AutoTextarea value={s.content} onChange={(v) => setSec(i, { content: v })} minRows={4} />
                      {edited && <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setSec(i, { content: s.original })}><Undo2 size={15} />Restaurar texto original</button>}
                    </div>
                  )}
                </div>
              );
            })}
          </section>

          {f.leftovers.some((l) => !l.added) && (
            <section className="card stack">
              <h2>Trechos não atribuídos</h2>
              <small className="muted">Partes do documento que não ficaram em nenhuma seção (ex.: cabeçalho da clínica). Inclua as que forem relevantes.</small>
              {f.leftovers.map((l, i) => !l.added && (
                <div key={i} className="imp-sec">
                  <div className="pre ink2" style={{ fontSize: 14 }}>{l.text}</div>
                  <button className="btn sm mt" onClick={() => addLeftover(i)}><Plus size={15} />Incluir como seção</button>
                </div>
              ))}
            </section>
          )}

          {f.fields.length > 0 && (
            <section className="card stack">
              <h2>Dados para o formulário de avaliação</h2>
              <small className="muted">Trechos do documento associados aos campos estruturados da plataforma. Ajudam em reavaliações, comparações e na assistente. Só os marcados são gravados.</small>
              {f.fields.map((x, i) => (
                <div key={i} className={`imp-sec ${x.include ? '' : 'off'}`}>
                  <label className="check">
                    <input type="checkbox" checked={x.include} onChange={(e) => setField(i, { include: e.target.checked })} />
                    <span><b>{x.label}</b>{' '}
                      {x.kind === 'interpretado' ? <span className="badge rascunho">interpretado — confirme</span> : x.verified ? <span className="badge aprovado">confere com o original</span> : <span className="badge err">não confere com o original</span>}
                    </span>
                  </label>
                  {x.type === 'select' ? <div className="ink2">Valor sugerido: <b>{x.value}</b>{x.evidence && <small className="muted"> — “{x.evidence.slice(0, 160)}”</small>}</div>
                    : <AutoTextarea value={x.value} onChange={(v) => setField(i, { value: v })} minRows={2} />}
                </div>
              ))}
            </section>
          )}
          {f.instruments.length > 0 && (
            <section className="card stack">
              <h2>Instrumentos citados</h2>
              <div className="chips">{f.instruments.map((n) => <span key={n} className="chip on">{n}</span>)}</div>
              <small className="muted">Serão registrados pelo nome. Resultados e escores permanecem no texto original.</small>
            </section>
          )}

          <div className="card imp-actions">
            {missing.length > 0 && <small style={{ color: 'var(--err)' }}>Falta: {missing.join(', ')}.</small>}
            <div className="row between" style={{ width: '100%' }}>
              <button className="btn ghost" onClick={discard} disabled={!!busy}><Trash2 size={16} />Descartar</button>
              <button className="btn primary" disabled={missing.length > 0 || !!busy} onClick={() => save(false)}>{busy === 'save' ? <Spinner label="Salvando…" /> : <><CheckCircle2 size={17} />Salvar no prontuário</>}</button>
            </div>
          </div>
        </div>
      </div>

      {dupModal && (
        <Modal title="Possível duplicidade" onClose={() => setDupModal(null)} footer={<>
          <button className="btn ghost" onClick={() => setDupModal(null)}>Voltar e revisar</button>
          <button className="btn danger solid" onClick={() => { setDupModal(null); save(true); }}>Importar mesmo assim</button>
        </>}>
          <div className="stack">
            {dupModal.map((d, i) => <div key={i} className="banner err"><Copy size={18} /><span>{d.text} {d.report_id && <Link to={`/relatorios/${d.report_id}`} target="_blank">Ver relatório</Link>}</span></div>)}
            <p className="ink2">Se for realmente outro documento (por exemplo, uma reavaliação no mesmo dia), você pode importar mesmo assim.</p>
          </div>
        </Modal>
      )}
    </>
  );
}
