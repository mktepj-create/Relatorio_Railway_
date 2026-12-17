import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Upload, LayoutTemplate, Star, ArrowLeft, ArrowUp, ArrowDown, Trash2, Plus, RefreshCw, Download, AlertTriangle, CheckCircle2, FileType2, FileText } from 'lucide-react';
import { get, post, put, del, upload, uploadMany, download, fmtDateTime } from '../api.js';
import { REPORT_KINDS, kindLabel } from '@shared/schema.js';
import { Field, Empty, Skeleton, AutoTextarea, Spinner, useAction, useConfirm, useToast } from '../ui.jsx';

export default function Templates() {
  const { id } = useParams();
  return id ? <TemplateDetail id={id} /> : <TemplateList />;
}

function TemplateList() {
  const [list, setList] = useState(null);
  const [f, setF] = useState({ file: null, kind: 'avaliacao_inicial', name: '' });
  const [busy, run] = useAction();
  const toast = useToast();
  const fileRef = useRef(null);
  const nav = useNavigate();
  const load = () => get('/templates').then(setList).catch((e) => toast(e, 'err'));
  useEffect(() => { load(); }, []); // eslint-disable-line
  useEffect(() => {
    if (!list?.some((t) => t.status === 'processando')) return;
    const t = setTimeout(load, 2500);
    return () => clearTimeout(t);
  }, [list]); // eslint-disable-line
  const send = () => run('up', async () => {
    const t = await upload('/templates', f.file, { kind: f.kind, name: f.name || undefined });
    setF({ file: null, kind: f.kind, name: '' });
    if (fileRef.current) fileRef.current.value = '';
    await load();
    return t;
  }, 'Modelo enviado. A análise da estrutura leva cerca de um minuto.');
  return (
    <>
      <div className="page-head"><div><h1>Modelos de relatório</h1><p>Seus documentos de referência. A IA segue a estrutura, o estilo e a formatação de cada modelo.</p></div></div>
      <div className="grid2" style={{ alignItems: 'start', gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)' }}>
        <section className="card">
          {!list ? <Skeleton lines={4} /> : list.length ? REPORT_KINDS.map((k) => {
            const items = list.filter((t) => t.kind === k.v);
            if (!items.length) return null;
            return (
              <div key={k.v} style={{ marginBottom: 16 }}>
                <h3 style={{ marginBottom: 6 }}>{k.l}</h3>
                <div className="list">{items.map((t) => (
                  <Link key={t.id} to={`/modelos/${t.id}`} className="list-item">
                    {t.source_type === 'docx' ? <FileType2 size={20} className="muted" /> : <FileText size={20} className="muted" />}
                    <div className="grow"><div className="title">{t.name}{t.is_default && <Star size={14} style={{ marginLeft: 6, color: 'var(--warn)', verticalAlign: '-2px' }} fill="currentColor" />}</div>
                      <small>{t.source_type?.toUpperCase()} · {t.status === 'pronto' ? `${t.sections_count} seções` : t.status === 'erro' ? 'falha na análise' : 'analisando estrutura…'}</small></div>
                    {t.status === 'processando' ? <Spinner /> : t.status === 'erro' ? <span className="badge err">erro</span> : <span className="badge aprovado">pronto</span>}
                  </Link>
                ))}</div>
              </div>
            );
          }) : <Empty icon={LayoutTemplate} title="Nenhum modelo cadastrado"><p>Sem modelo, o sistema usa uma estrutura padrão. Com o seu modelo, os relatórios saem no seu formato.</p></Empty>}
        </section>
        <section className="card stack">
          <h2>Enviar modelo</h2>
          <p className="ink2">Envie um relatório que você já usa (Word ou PDF). Prefira um documento sem dados reais de pacientes ou com dados fictícios.</p>
          <input ref={fileRef} className="input" type="file" accept=".docx,.doc,.odt,.rtf,.pdf" onChange={(e) => setF({ ...f, file: e.target.files?.[0] || null })} />
          <Field label="Tipo de documento"><select className="select" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{REPORT_KINDS.map((k) => <option key={k.v} value={k.v}>{k.l}</option>)}</select></Field>
          <Field label="Nome do modelo (opcional)"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <button className="btn primary" disabled={!f.file || !!busy} onClick={send}>{busy ? <Spinner /> : <Upload size={17} />}Enviar e analisar</button>
          <div className="banner"><div><b>Word (.docx) é o formato recomendado.</b> A exportação reaproveita o próprio arquivo: cabeçalho, rodapé, logotipo, fontes, cores e margens. Com PDF, a estrutura e o estilo são seguidos e a formatação vem de Configurações › Documento.</div></div>
        </section>
      </div>
    </>
  );
}

const TYPES = { identificacao: 'Identificação (dados do cadastro)', texto: 'Texto', objetivos: 'Objetivos terapêuticos', assinatura: 'Assinatura (automática)' };

function TemplateDetail({ id }) {
  const [t, setT] = useState(null);
  const [st, setSt] = useState(null);
  const [busy, run] = useAction();
  const nav = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const load = () => get(`/templates/${id}`).then((x) => { setT(x); setSt(x.structure ? JSON.parse(JSON.stringify(x.structure)) : null); }).catch((e) => toast(e, 'err'));
  useEffect(() => { load(); }, [id]); // eslint-disable-line
  useEffect(() => { if (t?.status !== 'processando') return; const h = setTimeout(load, 2500); return () => clearTimeout(h); }, [t]); // eslint-disable-line
  if (!t) return <div className="card"><Skeleton lines={6} /></div>;
  const setSec = (i, patch) => setSt({ ...st, sections: st.sections.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const move = (i, d) => { const s = [...st.sections]; [s[i], s[i + d]] = [s[i + d], s[i]]; setSt({ ...st, sections: s }); };
  const save = () => run('save', async () => { const r = await put(`/templates/${id}`, { name: t.name, kind: t.kind, document_title: st.document_title, sections: st.sections, style: st.style }); setT(r); setSt(JSON.parse(JSON.stringify(r.structure))); }, 'Modelo salvo.');
  const remove = async () => { if (await confirm({ title: 'Excluir modelo', message: 'Relatórios já criados com este modelo passam a usar a estrutura padrão na exportação.', danger: true, confirmLabel: 'Excluir' })) { await del(`/templates/${id}`).then(() => nav('/modelos')).catch((e) => toast(e, 'err')); } };
  return (
    <>
      <div className="page-head">
        <div className="row nowrap"><Link to="/modelos" className="icon-btn" aria-label="Voltar"><ArrowLeft size={20} /></Link><div><h1>{t.name}</h1><p>{kindLabel(t.kind)} · {t.source_type?.toUpperCase()} · {t.filename}{t.analyzedAt && ` · analisado em ${fmtDateTime(t.analyzedAt)}`}</p></div></div>
        <div className="row">
          <button className="btn ghost" onClick={() => run('dl', () => download(`/templates/${id}/original`))}><Download size={17} />Original</button>
          <button className="btn ghost" onClick={() => run('rp', async () => { await post(`/templates/${id}/reprocess`); load(); }, 'Reanálise iniciada.')} disabled={t.status === 'processando'}><RefreshCw size={17} />Analisar de novo</button>
          <button className="btn danger" onClick={remove}><Trash2 size={17} />Excluir</button>
        </div>
      </div>
      {t.status === 'processando' && <div className="card"><Spinner label="A IA está analisando a estrutura, o estilo e a formatação do modelo…" /></div>}
      {t.status === 'erro' && <div className="banner err"><AlertTriangle size={18} /><span>A análise falhou: {t.error || 'erro desconhecido'}. Use "Analisar de novo".</span></div>}
      {st && (
        <div className="stack" style={{ gap: 18 }}>
          <section className="card stack">
            <div className="grid3">
              <Field label="Nome do modelo"><input className="input" value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} /></Field>
              <Field label="Tipo"><select className="select" value={t.kind} onChange={(e) => setT({ ...t, kind: e.target.value })}>{REPORT_KINDS.map((k) => <option key={k.v} value={k.v}>{k.l}</option>)}</select></Field>
              <Field label="Título do documento"><input className="input" value={st.document_title || ''} onChange={(e) => setSt({ ...st, document_title: e.target.value })} /></Field>
            </div>
            <div className="row">
              {t.is_default ? <span className="badge pri"><Star size={13} fill="currentColor" />Modelo padrão para {kindLabel(t.kind)}</span>
                : <button className="btn sm" onClick={() => run('def', async () => { setT(await put(`/templates/${id}`, { is_default: true })); }, 'Definido como padrão.')}><Star size={15} />Usar como padrão deste tipo</button>}
              {t.source_type === 'docx' && (t.formatting?.unmatched?.length
                ? <span className="badge err"><AlertTriangle size={13} />{t.formatting.unmatched.length} título(s) não localizados no arquivo</span>
                : <span className="badge aprovado"><CheckCircle2 size={13} />Formatação do Word capturada</span>)}
            </div>
            {t.source_type === 'pdf' && <div className="banner warn"><AlertTriangle size={18} /><span><b>Modelo em PDF:</b> a estrutura e o estilo de escrita são seguidos, mas o layout (fontes, cores, cabeçalho, tabelas) não pode ser copiado de um PDF. Para o relatório sair <b>exatamente</b> com o layout do seu modelo, envie a versão em Word (.docx) do mesmo modelo.</span></div>}
            {t.source_type === 'docx' && <TemplateFonts id={id} />}
            {t.headerFooter?.length > 0 && <small className="muted">Detectado: {t.headerFooter.map((h) => `${h.part}${h.hasImage ? ' com imagem' : ''}${h.text ? ` "${h.text.slice(0, 60)}"` : ''}`).join(' · ')}{t.fonts?.default ? ` · fonte ${t.fonts.default}${t.fonts.size ? ` ${t.fonts.size}pt` : ''}` : ''}</small>}
          </section>

          <section className="card stack">
            <div className="card-head"><div><h2>Seções</h2><p className="hint">A ordem e os títulos abaixo são seguidos exatamente na geração. Mantenha os títulos iguais aos do arquivo para preservar a formatação.</p></div></div>
            {st.sections.map((s, i) => (
              <div key={i} className="group">
                <div className="group-body" style={{ borderTop: 0 }}>
                  <div className="row nowrap" style={{ alignItems: 'flex-end' }}>
                    <Field label={`Seção ${i + 1}`}><input className="input" value={s.title} onChange={(e) => setSec(i, { title: e.target.value })} /></Field>
                    <div className="row nowrap">
                      <button className="icon-btn sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Subir"><ArrowUp size={16} /></button>
                      <button className="icon-btn sm" disabled={i === st.sections.length - 1} onClick={() => move(i, 1)} aria-label="Descer"><ArrowDown size={16} /></button>
                      <button className="icon-btn sm" onClick={() => setSt({ ...st, sections: st.sections.filter((_, j) => j !== i) })} aria-label="Remover seção"><Trash2 size={16} /></button>
                    </div>
                  </div>
                  <div className="grid4">
                    <Field label="Tipo"><select className="select" value={s.type} onChange={(e) => setSec(i, { type: e.target.value })}>{Object.entries(TYPES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
                    <Field label="Nível"><select className="select" value={s.level} onChange={(e) => setSec(i, { level: Number(e.target.value) })}><option value={1}>Título</option><option value={2}>Subtítulo</option></select></Field>
                    <Field label="Profundidade"><select className="select" value={s.depth} onChange={(e) => setSec(i, { depth: e.target.value })}><option value="breve">Breve</option><option value="moderada">Moderada</option><option value="detalhada">Detalhada</option></select></Field>
                    <label className="check" style={{ alignSelf: 'end' }}><input type="checkbox" checked={s.required} onChange={(e) => setSec(i, { required: e.target.checked })} /><span>Obrigatória</span></label>
                  </div>
                  {s.type === 'identificacao' ? (
                    <Field label="Campos de identificação" hint="Separados por vírgula, na ordem do modelo. São preenchidos direto do cadastro.">
                      <input className="input" value={(s.identification_fields || []).join(', ')} onChange={(e) => setSec(i, { identification_fields: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })} />
                    </Field>
                  ) : s.type !== 'assinatura' && (
                    <div className="grid2">
                      <Field label="Finalidade"><AutoTextarea value={s.purpose} onChange={(v) => setSec(i, { purpose: v })} minRows={1} /></Field>
                      <Field label="Conteúdo esperado"><AutoTextarea value={s.expected_content} onChange={(v) => setSec(i, { expected_content: v })} minRows={1} /></Field>
                    </div>
                  )}
                  {s.example_excerpt && <details><summary><small>Trecho de referência da sua escrita</small></summary><div className="excerpt mt">{s.example_excerpt}</div></details>}
                </div>
              </div>
            ))}
            <button className="btn sm" style={{ alignSelf: 'flex-start' }} onClick={() => setSt({ ...st, sections: [...st.sections, { key: `secao_${st.sections.length + 1}`, title: 'Nova seção', level: 1, type: 'texto', required: false, purpose: '', expected_content: '', depth: 'moderada', data_sources: [], identification_fields: [], example_excerpt: '' }] })}><Plus size={16} />Adicionar seção</button>
          </section>

          <section className="card stack">
            <h2>Padrão de escrita identificado</h2>
            <div className="grid2">
              {[['person', 'Pessoa gramatical'], ['verb_tense', 'Tempos verbais'], ['tone', 'Tom'], ['paragraphing', 'Organização dos parágrafos']].map(([k, l]) => (
                <Field key={k} label={l}><input className="input" value={st.style?.[k] || ''} onChange={(e) => setSt({ ...st, style: { ...st.style, [k]: e.target.value } })} /></Field>
              ))}
            </div>
            {st.style?.vocabulary?.length > 0 && <div><small className="muted">Vocabulário recorrente</small><div className="chips mt">{st.style.vocabulary.map((v) => <span key={v} className="badge">{v}</span>)}</div></div>}
          </section>
          <div className="row" style={{ justifyContent: 'flex-end', position: 'sticky', bottom: 12 }}><button className="btn primary" onClick={save} disabled={!!busy} style={{ boxShadow: 'var(--shadow)' }}>{busy === 'save' ? <Spinner /> : 'Salvar modelo'}</button></div>
        </div>
      )}
    </>
  );
}

// Fontes do modelo: o Word usa as fontes do computador; o PDF é gerado no servidor e precisa delas instaladas lá.
function TemplateFonts({ id }) {
  const [d, setD] = useState(null);
  const [busy, run] = useAction();
  const input = useRef(null);
  const toast = useToast();
  const load = () => get(`/templates/${id}/fonts`).then(setD).catch(() => setD({ fonts: [] }));
  useEffect(() => { load(); }, [id]); // eslint-disable-line
  if (!d?.fonts?.length) return null;
  const missing = d.fonts.filter((f) => f.status === 'ausente');
  const send = (files) => run('f', async () => {
    const r = await uploadMany('/fonts', [...files]);
    toast(`Fonte(s) instalada(s): ${r.added.map((a) => a.family).join(', ')}.`);
    if (input.current) input.current.value = '';
    await load();
  });
  return (
    <div className={`banner ${missing.length ? 'warn' : 'ok'}`} style={{ alignItems: 'flex-start' }}>
      {missing.length ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
      <div className="stack tight" style={{ flex: 1 }}>
        <span><b>Fontes do modelo:</b> {d.fonts.map((f) => `${f.name}${f.status === 'instalada' ? ' ✓' : f.status === 'compativel' ? ` ✓ (equivalente de mesmas medidas: ${f.substitute})` : ' — falta no servidor'}`).join(' · ')}</span>
        {missing.length > 0 && <span>O Word exportado usa a fonte do seu computador e fica idêntico. Para o <b>PDF</b> sair com a mesma fonte, envie o arquivo de: <b>{missing.map((f) => f.name).join(', ')}</b> (.ttf ou .otf — no Windows, em C:\\Windows\\Fonts; no Mac, no app Catálogo de Fontes, "Mostrar no Finder"). Envie também as variações negrito e itálico, se o modelo usar.</span>}
        {missing.length > 0 && <div><button className="btn sm" disabled={!!busy} onClick={() => input.current?.click()}>{busy ? <Spinner label="Instalando…" /> : <><Upload size={15} />Enviar arquivos da fonte</>}</button>
          <input ref={input} type="file" multiple accept=".ttf,.otf,.ttc" hidden onChange={(e) => send(e.target.files)} /></div>}
      </div>
    </div>
  );
}
