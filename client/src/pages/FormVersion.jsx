// Conferência da extração de um documento da biblioteca: página a página, lado a lado com o original.
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, AlertTriangle, Download, Pencil, Plus, Trash2, RefreshCw, ShieldCheck, Loader2, Copy, EyeOff, Eye } from 'lucide-react';
import { get, post, put, del, download, fmtDateTime } from '../api.js';
import { Modal, Field, Skeleton, useToast, useConfirm } from '../ui.jsx';

const TYPE = { secao: 'Seção', subtitulo: 'Subtítulo', instrucao: 'Instrução', pergunta: 'Pergunta', observacao: 'Observação', texto_terapeuta: 'Uso da terapeuta' };
const AUD = { responsavel: 'Responsáveis respondem', identificacao: 'Identificação', terapeuta: 'Só a terapeuta (oculto aos pais)' };
const ANS = { texto_curto: 'Texto curto', texto_longo: 'Texto longo', data: 'Data', numero: 'Número', sim_nao: 'Sim/Não', escolha_unica: 'Escolha única', multipla_escolha: 'Múltipla escolha', escala: 'Escala', nenhum: 'Sem resposta' };
const BIND = { radio: 'Grupo de opções', checkboxes: 'Caixas de seleção', checkbox: 'Caixa única', text: 'Campo de texto', date_parts: 'Data em campos separados', none: 'Sem campo' };
const PRE = { '': 'Não', nome_crianca: 'Nome da criança', data_nascimento: 'Data de nascimento', idade: 'Idade', sexo: 'Sexo', escola: 'Escola', nome_responsavel: 'Nome do responsável', parentesco: 'Parentesco', data_preenchimento: 'Data do preenchimento' };

export default function FormVersion() {
  const { id } = useParams();
  const [v, setV] = useState(null);
  const [err, setErr] = useState(null);
  const [page, setPage] = useState(0);
  const [edit, setEdit] = useState(null);
  const [busy, setBusy] = useState(false);
  const [imgCount, setImgCount] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();
  const nav = useNavigate();
  const load = () => get(`/forms/versions/${id}`).then((x) => { setV(x); setErr(null); }).catch(setErr);
  useEffect(() => { setV(null); load(); }, [id]); // eslint-disable-line
  useEffect(() => { if (v?.status === 'processando') { const t = setTimeout(load, 4000); return () => clearTimeout(t); } return undefined; }, [v]); // eslint-disable-line
  useEffect(() => { if (v && v.status !== 'processando' && v.status !== 'erro' && imgCount == null) get(`/forms/versions/${id}/page-count`).then((r) => setImgCount(r.pages)).catch(() => setImgCount(0)); }, [v, id, imgCount]);
  const blocks = useMemo(() => (v?.blocks || []).filter((b) => b.page === page), [v, page]);
  if (err) return <div className="card"><h2>Documento não encontrado</h2><p className="ink2">{err.message}</p><Link className="btn" to="/questionarios#biblioteca">Voltar</Link></div>;
  if (!v) return <div className="card"><Skeleton lines={8} /></div>;
  const editable = v.status === 'conferencia';
  const a = v.audit || {};
  const pages = v.pages || [];
  const cur = pages.find((p) => p.index === page);
  const apply = (r) => setV((x) => ({ ...x, ...(r.block ? { blocks: x.blocks.map((b) => (b.id === r.block.id ? r.block : b)) } : {}), audit: r.audit || x.audit, blockers: r.blockers || x.blockers, ...(r.page ? { pages: x.pages.map((p) => (p.index === r.page.index ? r.page : p)) } : {}) }));

  const confirmPage = async (confirmed) => {
    try { apply(await post(`/forms/versions/${id}/pages/${page}/confirm`, { confirmed })); if (confirmed && page < pages.length - 1) setPage(page + 1); } catch (e) { toast(e, 'err'); }
  };
  const approve = async () => {
    if (!(await confirm({ title: 'Aprovar documento', message: `Ao aprovar, a versão ${v.version} fica disponível para envio aos responsáveis e não poderá mais ser alterada (alterações futuras criam uma nova versão).\n\nPerguntas para os responsáveis: ${a.forGuardians}\nCampos do documento ligados: ${a.fieldsMapped} de ${a.fieldsTotal}` }))) return;
    setBusy(true);
    try { await post(`/forms/versions/${id}/approve`); toast('Documento aprovado e disponível para envio.'); load(); } catch (e) { toast(e.data?.blockers ? `${e.message} ${e.data.blockers.join(' ')}` : e, 'err'); } finally { setBusy(false); }
  };
  const act = async (fn, okMsg) => { setBusy(true); try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { toast(e, 'err'); return null; } finally { setBusy(false); } };

  return (
    <>
      <div className="page-head">
        <div>
          <Link to="/questionarios#biblioteca" className="muted row" style={{ textDecoration: 'none', gap: 6, fontSize: 14 }}><ArrowLeft size={15} />Biblioteca</Link>
          <h1>{v.template?.name}</h1>
          <p>{v.code} · versão {v.version} · <b>{v.statusLabel}</b>{v.approved_at ? ` em ${fmtDateTime(v.approved_at)}` : ''} · {v.source_type === 'pdf' ? 'PDF preenchível' : 'Word com campos'}{v.uses ? ` · usada em ${v.uses} envio(s)` : ''}</p>
        </div>
        <div className="row">
          <button className="btn sm" onClick={() => download(`/forms/versions/${id}/file/original`).catch((e) => toast(e, 'err'))}><Download size={16} />Original enviado</button>
          {v.blank_file_id && <button className="btn sm" onClick={() => download(`/forms/versions/${id}/file/blank`).catch((e) => toast(e, 'err'))}><Download size={16} />Cópia em branco</button>}
          {(v.status === 'erro' || v.status === 'conferencia') && <button className="btn sm" disabled={busy} onClick={async () => { if (await confirm({ title: 'Processar novamente', message: 'A leitura será refeita do zero e as conferências desta versão serão descartadas.' })) { await act(() => post(`/forms/versions/${id}/reprocess`)); setImgCount(null); load(); } }}><RefreshCw size={16} />Processar novamente</button>}
          {['aprovado', 'substituido'].includes(v.status) && <button className="btn sm" disabled={busy} onClick={async () => { const r = await act(() => post(`/forms/versions/${id}/revise`), 'Nova versão criada para revisão.'); if (r) nav(`/questionarios/documentos/${r.id}`); }}><Copy size={16} />Criar nova versão para revisar</button>}
          {!['aprovado', 'substituido'].includes(v.status) && !v.uses && <button className="btn sm danger" disabled={busy} onClick={async () => { if (await confirm({ title: 'Excluir versão', danger: true, message: 'Excluir esta versão não aprovada?' })) { await act(() => del(`/forms/versions/${id}`)); nav('/questionarios#biblioteca'); } }}><Trash2 size={16} />Excluir</button>}
          {editable && <button className="btn primary" disabled={busy || v.blockers?.length > 0} onClick={approve} title={v.blockers?.join(' ')}><ShieldCheck size={17} />Aprovar documento</button>}
        </div>
      </div>

      {v.status === 'processando' && <div className="card row"><Loader2 size={20} style={{ animation: 'spin .8s linear infinite' }} /><div><b>Lendo o documento…</b><div className="muted">{v.processing?.step || 'na fila'} — pode levar alguns minutos em documentos digitalizados. Pode sair desta tela.</div></div></div>}
      {v.status === 'erro' && <div className="banner err"><AlertTriangle size={18} /><span>{v.processing?.error}</span></div>}

      {v.status !== 'processando' && v.status !== 'erro' && (
        <div className="stack">
          <section className="card stack tight">
            <div className="card-head" style={{ marginBottom: 0 }}><h2>Auditoria da extração</h2>{a.errors ? <span className="badge err">{a.errors} problema(s) a resolver</span> : <span className="badge aprovado">Sem problemas bloqueantes</span>}</div>
            <div className="grid4">
              <div className="stat" style={{ padding: 0 }}><b>{a.questions}</b><span>perguntas ({a.forGuardians} para os responsáveis)</span></div>
              <div className="stat" style={{ padding: 0 }}><b>{a.fieldsMapped}/{a.fieldsTotal}</b><span>campos do documento ligados{a.fieldsIgnored ? ` · ${a.fieldsIgnored} não usados` : ''}</span></div>
              <div className="stat" style={{ padding: 0 }}><b>{a.instructions + a.sections}</b><span>títulos e instruções</span></div>
              <div className="stat" style={{ padding: 0 }}><b>{a.verified}/{(v.blocks || []).length}</b><span>textos conferidos com o original</span></div>
            </div>
            {v.originalHadAnswers && <div className="banner warn"><AlertTriangle size={18} /><span>O arquivo enviado já continha respostas preenchidas. Elas foram mantidas no original guardado, mas o sistema usa uma cópia com todos os campos limpos — nenhuma resposta antiga vai para outras crianças.</span></div>}
            {editable && v.blockers?.length > 0 && <div className="banner"><AlertTriangle size={18} /><span>Para aprovar: {v.blockers.join(' ')}</span></div>}
            {a.issues?.length > 0 && (
              <details open={a.errors > 0 && a.errors < 25}>
                <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{a.issues.length} apontamento(s)</summary>
                <ul className="fq-checks" style={{ marginTop: 8, maxHeight: 260, overflow: 'auto' }}>
                  {a.issues.map((i, k) => {
                    const b = i.block && v.blocks.find((x) => x.id === i.block);
                    return (
                      <li key={k}>{i.level === 'erro' ? <AlertTriangle size={15} color="var(--err)" /> : <AlertTriangle size={15} color="var(--warn)" />}
                        <span>{i.text}{b && <> <button className="btn ghost sm" style={{ minHeight: 0, padding: '0 4px' }} onClick={() => setPage(b.page)}>ver na página {b.page + 1}</button></>}
                          {i.field && editable && <> <button className="btn ghost sm" style={{ minHeight: 0, padding: '0 4px' }} onClick={async () => apply(await post(`/forms/versions/${id}/ignore-field`, { field: i.field, ignored: true }))}><EyeOff size={13} />marcar como não usado</button></>}</span></li>
                    );
                  })}
                </ul>
              </details>
            )}
            {v.ignoredFields?.length > 0 && <small className="muted">Campos marcados como não usados: {v.ignoredFields.map((f) => <span key={f} className="badge" style={{ marginRight: 4 }}>{f}{editable && <button className="icon-btn sm" style={{ minHeight: 0, height: 16 }} title="Voltar a considerar" onClick={async () => apply(await post(`/forms/versions/${id}/ignore-field`, { field: f, ignored: false }))}><Eye size={12} /></button>}</span>)}</small>}
          </section>

          <div className="row between">
            <div className="fq-pages" aria-label={v.source_type === 'pdf' ? 'Páginas' : 'Partes'}>
              {pages.map((p) => <button key={p.index} className={`${p.index === page ? 'on' : ''} ${p.confirmed ? 'ok' : ''}`} onClick={() => setPage(p.index)} title={p.confirmed ? 'Conferida' : 'Não conferida'}>{p.index + 1}{p.confirmed ? ' ✓' : ''}</button>)}
            </div>
            {editable && cur && (cur.confirmed ? <button className="btn sm" onClick={() => confirmPage(false)}>Reabrir conferência desta {v.source_type === 'pdf' ? 'página' : 'parte'}</button>
              : <button className="btn sm primary" onClick={() => confirmPage(true)}><CheckCircle2 size={16} />Conferi: {v.source_type === 'pdf' ? 'página' : 'parte'} {page + 1} idêntica ao original</button>)}
          </div>
          {cur?.ocr && <div className="banner warn"><AlertTriangle size={18} /><span>Página digitalizada (imagem): os textos foram lidos por OCR{cur.ocrConfidence != null ? ` (confiança média ${cur.ocrConfidence}%)` : ''}. Compare palavra por palavra com a imagem ao lado e corrija o que for preciso antes de confirmar.</span></div>}
          {cur?.unreadable?.length > 0 && <div className="banner err"><AlertTriangle size={18} /><span>Trechos marcados como ilegíveis: {cur.unreadable.join('; ')}</span></div>}

          <div className="fq-split">
            <div className="fq-page">
              {v.source_type === 'pdf' ? <img src={`/api/forms/versions/${id}/pages/${page + 1}`} alt={`Página ${page + 1} do documento original`} />
                : imgCount ? Array.from({ length: imgCount }, (_, i) => <img key={i} src={`/api/forms/versions/${id}/pages/${i + 1}`} alt={`Página ${i + 1}`} loading="lazy" style={{ borderBottom: '1px solid #ddd' }} />) : <div className="muted" style={{ padding: 16 }}>Carregando pré-visualização…</div>}
            </div>
            <div className="fq-blocks">
              {!blocks.length && <div className="card muted">Nenhum item nesta {v.source_type === 'pdf' ? 'página' : 'parte'}.</div>}
              {blocks.map((b) => <BlockCard key={b.id} b={b} editable={editable} onEdit={() => setEdit(b)} onAddAfter={() => setEdit({ after: b.id, page: b.page, type: 'pergunta', text: '', number: '', answer_type: 'texto_curto', audience: 'responsavel', binding: { kind: 'none', field: '', fields: [] }, options: [], prefill: '' })} />)}
              {editable && <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setEdit({ page, type: 'pergunta', text: '', number: '', answer_type: 'texto_curto', audience: 'responsavel', binding: { kind: 'none', field: '', fields: [] }, options: [], prefill: '', after: blocks[blocks.length - 1]?.id })}><Plus size={15} />Incluir item que faltou</button>}
            </div>
          </div>
        </div>
      )}
      {edit && <BlockEditor v={v} b={edit} onClose={() => setEdit(null)} onSaved={(r, isNew) => { setEdit(null); if (isNew) load(); else apply(r); }} onDelete={async () => { if (!(await confirm({ title: 'Remover item', danger: true, message: 'Remover este item da estrutura digital? O documento original não é alterado.' }))) return; try { apply(await del(`/forms/versions/${id}/blocks/${edit.id}`)); setEdit(null); load(); } catch (e) { toast(e, 'err'); } }} />}
    </>
  );
}

function BlockCard({ b, editable, onEdit, onAddAfter }) {
  const cls = b.audience === 'terapeuta' || b.type === 'texto_terapeuta' ? 'ther' : !b.verified ? (b.ocr ? 'warn' : 'err') : '';
  const heading = b.type === 'secao' || b.type === 'subtitulo';
  return (
    <div className={`fq-block ${cls}`}>
      <div className="fq-meta">
        <span className="badge">{TYPE[b.type]}</span>
        {b.type === 'pergunta' && <span>{ANS[b.answer_type]}</span>}
        {b.type === 'pergunta' && <span>· {AUD[b.audience]}</span>}
        {b.binding?.kind !== 'none' && <span>· {BIND[b.binding.kind]}: {b.binding.kind === 'checkboxes' ? `${b.options.length} caixas` : b.binding.kind === 'date_parts' ? b.binding.fields.map((f) => f.name).join(', ') : b.binding.field}</span>}
        {b.prefill && <span>· preenchido pelo cadastro ({PRE[b.prefill]})</span>}
        {b.verified ? <span style={{ color: 'var(--ok)', marginLeft: 'auto' }}>✓ conferido</span> : <span style={{ color: b.ocr ? 'var(--warn)' : 'var(--err)', marginLeft: 'auto' }}>conferir</span>}
      </div>
      <div className="fq-text" style={heading ? { fontWeight: 700 } : null}>{b.number && <b>{b.number}. </b>}{b.text || <i className="muted">(sem texto)</i>}</div>
      {b.options?.length > 0 && <div className="fq-meta">{b.options.map((o, i) => <span key={i} className="badge">{o.label && o.label !== o.value ? `${o.label} = ${o.value}` : o.value}</span>)}</div>}
      {b.verifyNote && <small style={{ color: b.ocr ? 'var(--warn)' : 'var(--err)' }}>{b.verifyNote}</small>}
      {editable && <div className="row" style={{ gap: 4 }}><button className="btn ghost sm" onClick={onEdit}><Pencil size={14} />Corrigir / confirmar</button><button className="btn ghost sm" onClick={onAddAfter}><Plus size={14} />Item depois deste</button></div>}
    </div>
  );
}

function BlockEditor({ v, b, onClose, onSaved, onDelete }) {
  const [f, setF] = useState(() => ({ ...b, binding: { kind: 'none', field: '', fields: [], ...(b.binding || {}) }, options: b.options || [], required: !!b.required }));
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const isNew = !b.id;
  const set = (k, val) => setF((x) => ({ ...x, [k]: val }));
  const setBind = (k, val) => setF((x) => ({ ...x, binding: { ...x.binding, [k]: val } }));
  const inv = v.inventory || [];
  const field = inv.find((x) => x.name === f.binding.field);
  const save = async () => {
    setBusy(true);
    const body = { type: f.type, text: f.text, number: f.number || '', answer_type: f.answer_type, audience: f.audience, binding: f.binding, options: f.options, prefill: f.prefill || '', required: !!f.required, page: f.page };
    try {
      const r = isNew ? await post(`/forms/versions/${v.id}/blocks`, { ...body, after: b.after }) : await put(`/forms/versions/${v.id}/blocks/${b.id}`, body);
      onSaved(r, isNew);
    } catch (e) { toast(e, 'err'); setBusy(false); }
  };
  const useFieldOptions = () => { if (field?.options?.length) set('options', field.options.map((o) => ({ value: o, label: f.options.find((x) => x.value === o)?.label || o }))); };
  return (
    <Modal size="lg" title={isNew ? 'Incluir item' : 'Corrigir / confirmar item'} onClose={onClose} footer={<>
      {!isNew && <button className="btn danger" style={{ marginRight: 'auto' }} onClick={onDelete}><Trash2 size={15} />Remover</button>}
      <button className="btn ghost" onClick={onClose}>Cancelar</button>
      <button className="btn primary" disabled={busy} onClick={save}>{isNew ? 'Incluir' : 'Salvar como conferido'}</button>
    </>}>
      <div className="stack">
        <div className="banner"><AlertTriangle size={16} /><span>O texto precisa ficar <b>exatamente</b> como no documento original — mesmas palavras, acentos e pontuação.</span></div>
        <div className="grid3">
          <Field label="Tipo"><select className="input" value={f.type} onChange={(e) => set('type', e.target.value)}>{Object.entries(TYPE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Numeração impressa"><input className="input" value={f.number} onChange={(e) => set('number', e.target.value)} /></Field>
          <Field label="Quem preenche"><select className="input" value={f.audience} onChange={(e) => set('audience', e.target.value)}>{Object.entries(AUD).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        </div>
        <Field label="Texto (literal)"><textarea className="textarea" rows={4} value={f.text} onChange={(e) => set('text', e.target.value)} /></Field>
        {(f.type === 'pergunta' || f.type === 'texto_terapeuta') && <>
          <div className="grid3">
            <Field label="Tipo de resposta"><select className="input" value={f.answer_type} onChange={(e) => set('answer_type', e.target.value)}>{Object.entries(ANS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <Field label="Preencher com o cadastro"><select className="input" value={f.prefill || ''} onChange={(e) => set('prefill', e.target.value)}>{Object.entries(PRE).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            <Field label="Obrigatória?" hint="Só se o original exigir."><select className="input" value={f.required ? '1' : ''} onChange={(e) => set('required', !!e.target.value)}><option value="">Não</option><option value="1">Sim</option></select></Field>
          </div>
          <div className="grid2">
            <Field label="Onde a resposta entra no documento"><select className="input" value={f.binding.kind} onChange={(e) => setBind('kind', e.target.value)}>{Object.entries(BIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
            {['radio', 'text', 'checkbox'].includes(f.binding.kind) && <Field label="Campo do documento"><select className="input" value={f.binding.field} onChange={(e) => setBind('field', e.target.value)}><option value="">Selecione</option>{inv.map((x) => <option key={x.name} value={x.name}>{x.name}{x.label ? ` — ${x.label}` : ''} ({x.kind})</option>)}</select></Field>}
          </div>
          {f.binding.kind === 'date_parts' && (
            <div className="stack tight">{['dia', 'mes', 'ano'].map((role) => {
              const cur = f.binding.fields.find((x) => x.role === role)?.name || '';
              return <Field key={role} label={`Campo do ${role}`}><select className="input" value={cur} onChange={(e) => setBind('fields', [...f.binding.fields.filter((x) => x.role !== role), ...(e.target.value ? [{ name: e.target.value, role }] : [])])}><option value="">—</option>{inv.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}</select></Field>;
            })}</div>
          )}
          <div className="stack tight">
            <div className="row between"><b>Alternativas</b><div className="row">{f.binding.kind === 'radio' && field?.options?.length > 0 && <button className="btn sm ghost" onClick={useFieldOptions}>Usar as opções do campo</button>}<button className="btn sm ghost" onClick={() => set('options', [...f.options, { value: '', label: '' }])}><Plus size={14} />Alternativa</button></div></div>
            {f.options.map((o, i) => (
              <div key={i} className="row nowrap">
                {f.binding.kind === 'checkboxes'
                  ? <select className="input" style={{ maxWidth: 260 }} value={o.value} onChange={(e) => set('options', f.options.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}><option value="">Caixa do documento…</option>{inv.filter((x) => x.kind === 'checkbox').map((x) => <option key={x.name} value={x.name}>{x.name}{x.label ? ` — ${x.label}` : ''}</option>)}</select>
                  : <input className="input" style={{ maxWidth: 140 }} placeholder="valor" value={o.value} onChange={(e) => set('options', f.options.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />}
                <input className="input" placeholder="rótulo literal" value={o.label} onChange={(e) => set('options', f.options.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
                <button className="icon-btn" onClick={() => set('options', f.options.filter((_, j) => j !== i))} aria-label="Remover"><Trash2 size={15} /></button>
              </div>
            ))}
          </div>
        </>}
      </div>
    </Modal>
  );
}
