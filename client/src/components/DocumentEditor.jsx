import { useCallback, useEffect, useRef, useState } from 'react';
import { Sparkles, Square, History, Save, Wand2, EyeOff, Eye, AlertTriangle, RefreshCw, TextSelect, Check, ArrowUp, ArrowDown, Trash2, Plus } from 'lucide-react';
import { stream, post, put, get, local, fmtDateTime } from '../api.js';
import { AutoTextarea, Modal, Spinner, useAction, useConfirm, useToast, useDebounced, Empty } from '../ui.jsx';

export default function DocumentEditor({ rep, setRep, locked, focusSection, setSaveState, autoGen, onAutoGenDone }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [doc, setDoc] = useState(rep.content);
  const ver = useRef(rep.content_version);
  const [gen, setGen] = useState(null); // { text, status }
  const [instruction, setInstruction] = useState('');
  const [conflict, setConflict] = useState(false);
  const [versions, setVersions] = useState(false);
  const [rewrite, setRewrite] = useState(null);
  const abort = useRef(null);
  const draftKey = `to-doc-${rep.id}`;
  const dirty = useRef(false);

  useEffect(() => { setDoc(rep.content); ver.current = rep.content_version; }, [rep.content_version]); // eslint-disable-line

  // Recuperação de texto não salvo deste navegador.
  const [recover, setRecover] = useState(() => {
    const d = local.get(draftKey);
    return d && d.base_version === rep.content_version && JSON.stringify(d.doc) !== JSON.stringify(rep.content) ? d : null;
  });

  const save = useCallback(async (next, snapshot) => {
    setSaveState('saving');
    try {
      const r = await put(`/reports/${rep.id}/content`, { content_version: ver.current, title: next.title, sections: next.sections, ...(snapshot ? { snapshot } : {}) });
      ver.current = r.content_version;
      dirty.current = false;
      local.del(draftKey);
      setRep((x) => ({ ...x, content: r.content, content_version: r.content_version }));
      setSaveState('saved');
      if (snapshot) toast('Versão salva no histórico.');
    } catch (e) {
      if (e.status === 409) { setConflict(true); setSaveState('error'); }
      else { setSaveState('error'); toast(e, 'err'); }
    }
  }, [rep.id]); // eslint-disable-line
  const [saveSoon, saveNow] = useDebounced(save, 1400);

  const edit = (next) => {
    setDoc(next);
    dirty.current = true;
    local.set(draftKey, { doc: next, base_version: ver.current, at: Date.now() });
    setSaveState('pending');
    saveSoon(next);
  };
  const setSection = (key, patch) => edit({ ...doc, sections: doc.sections.map((s) => (s.key === key ? { ...s, ...patch } : s)) });
  // Estrutura livre: incluir, excluir e reordenar seções.
  const addSection = (index) => {
    let n = 1;
    while (doc.sections.some((s) => s.key === `secao_${n}`)) n++;
    const sections = [...doc.sections];
    sections.splice(index, 0, { key: `secao_${n}`, title: 'Nova seção', level: 1, type: 'texto', content: '' });
    edit({ ...doc, sections });
    setTimeout(() => { const el = document.querySelector(`#sec-secao_${n} .sec-title`); el?.focus(); el?.select(); }, 60);
  };
  const moveSection = (index, dir) => {
    const j = index + dir;
    if (j < 0 || j >= doc.sections.length) return;
    const sections = [...doc.sections];
    [sections[index], sections[j]] = [sections[j], sections[index]];
    edit({ ...doc, sections });
  };
  const removeSection = async (s) => {
    if (!(await confirm({ title: 'Excluir seção', danger: true, confirmLabel: 'Excluir', message: `A seção "${s.title}" será retirada do documento. A versão anterior fica no histórico de versões (use "Salvar versão" antes, se quiser um ponto de restauração).` }))) return;
    edit({ ...doc, sections: doc.sections.filter((x) => x.key !== s.key) });
  };

  useEffect(() => {
    const h = (e) => { if (dirty.current) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', h);
    return () => { window.removeEventListener('beforeunload', h); if (dirty.current) saveNow(doc); };
  }, []); // eslint-disable-line

  useEffect(() => {
    if (!focusSection) return;
    const el = document.getElementById(`sec-${focusSection}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el?.querySelector('textarea')?.focus();
  }, [focusSection]);

  // Geração iniciada a pedido da assistente.
  useEffect(() => {
    if (!autoGen || locked) return;
    onAutoGenDone?.();
    if (autoGen.instruction) setInstruction(autoGen.instruction);
    generate(autoGen.instruction);
  }, [autoGen?.t]); // eslint-disable-line

  const generate = async (instr) => {
    const useInstruction = typeof instr === 'string' ? instr : instruction;
    if (doc?.sections?.length && !(await confirm({ title: 'Gerar novamente', message: 'O texto atual será substituído por uma nova geração. A versão atual fica guardada no histórico de versões e pode ser restaurada.', confirmLabel: 'Gerar novamente' }))) return;
    const ctrl = new AbortController();
    abort.current = ctrl;
    setGen({ text: '', status: 'Preparando…' });
    try {
      await stream(`/reports/${rep.id}/generate`, { instruction: useInstruction || undefined }, {
        signal: ctrl.signal,
        onEvent: (ev, data) => {
          if (ev === 'status') setGen((g) => ({ ...g, status: data.message }));
          if (ev === 'delta') setGen((g) => ({ ...g, status: 'Redigindo…', text: g.text + data.text }));
          if (ev === 'done') {
            ver.current = data.content_version;
            setDoc(data.content);
            setRep((x) => ({ ...x, content: data.content, content_version: data.content_version, review: null }));
            local.del(draftKey);
            toast('Relatório gerado. Revise e edite à vontade.');
          }
          if (ev === 'error') toast(data.error, 'err');
        },
      });
    } catch (e) { if (e.name !== 'AbortError') toast(e, 'err'); else toast('Geração cancelada. Nada foi alterado.'); }
    finally { setGen(null); abort.current = null; }
  };

  const reloadServer = async () => {
    const r = await get(`/reports/${rep.id}`);
    local.set(`${draftKey}-conflict`, { doc, at: Date.now() });
    setRep(r); setDoc(r.content); ver.current = r.content_version; setConflict(false); dirty.current = false;
    toast('Versão do servidor carregada. Sua versão local foi guardada neste navegador.');
  };


  if (gen) {
    return (
      <div className="stack">
        <div className="row between"><span className="row"><Spinner /><b>{gen.status}</b></span><button className="btn" onClick={() => abort.current?.abort()}><Square size={16} />Cancelar</button></div>
        <div className="sheet"><div className="stream">{gen.text.replace(/@@SECAO:([^@]+)@@/g, '\n— $1 —\n').replace('@@PENDENCIAS@@', '\n— Pendências —\n') || 'Aguardando o início da redação…'}</div></div>
      </div>
    );
  }

  if (!doc?.sections?.length) {
    return (
      <div className="card">
        <Empty icon={Sparkles} title="O documento ainda não foi gerado">
          <p style={{ maxWidth: 560 }}>A IA redige o relatório seguindo {rep.template ? <>o modelo <b>{rep.template.name}</b></> : 'a estrutura padrão'} e apenas com os dados registrados. A identificação é preenchida direto do cadastro; o texto fica livre para você editar.</p>
          {rep.missing?.filter((m) => !m.info).length > 0 && <div className="banner warn" style={{ textAlign: 'left' }}><AlertTriangle size={18} />Há {rep.missing.filter((m) => !m.info).length} campos principais vazios. Você pode gerar assim mesmo — as lacunas aparecerão como pendências.</div>}
          {!locked && <>
            <AutoTextarea value={instruction} onChange={setInstruction} minRows={1} placeholder="Orientação opcional (ex.: conclusão mais sucinta)" style={{ maxWidth: 560 }} />
            <button className="btn ai" onClick={generate}><Sparkles size={18} />Gerar relatório</button>
          </>}
        </Empty>
      </div>
    );
  }

  return (
    <div className="stack">
      {recover && (
        <div className="banner warn"><AlertTriangle size={18} /><span style={{ flex: 1 }}>Há alterações não salvas deste navegador ({fmtDateTime(recover.at)}).</span>
          <button className="btn sm" onClick={() => { edit(recover.doc); setRecover(null); }}>Recuperar</button>
          <button className="btn ghost sm" onClick={() => { local.del(draftKey); setRecover(null); }}>Descartar</button></div>
      )}
      {conflict && (
        <div className="banner err"><AlertTriangle size={18} /><span style={{ flex: 1 }}>O texto foi alterado em outra janela. Para evitar sobrescrever, carregue a versão do servidor (a sua fica guardada neste navegador).</span>
          <button className="btn sm" onClick={reloadServer}>Carregar versão do servidor</button></div>
      )}
      <div className="row">
        {!locked && <button className="btn ai-soft" onClick={generate}><RefreshCw size={17} />Gerar novamente</button>}
        {!locked && <button className="btn" onClick={() => saveNow(doc, 'Versão salva manualmente')}><Save size={17} />Salvar versão</button>}
        <button className="btn ghost" onClick={() => setVersions(true)}><History size={17} />Histórico de versões</button>
      </div>
      {doc.pending?.length > 0 && (
        <details className="banner ai" open={doc.pending.length <= 4}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{doc.pending.length} ponto(s) para confirmar ou complementar</summary>
          <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>{doc.pending.map((p, i) => <li key={i}>{p}</li>)}</ul>
        </details>
      )}
      <div className="sheet">
        <AutoTextarea className="doc-title" value={doc.title || ''} onChange={(v) => edit({ ...doc, title: v.replace(/\n/g, ' ') })} disabled={locked} minRows={1} aria-label="Título do documento" />
        {doc.sections.map((s, idx) => (
          <div key={s.key}>
          {!locked && <div className="add-sec"><button className="btn ghost sm" onClick={() => addSection(idx)} title="Incluir uma seção aqui"><Plus size={14} />Seção aqui</button></div>}
          <section id={`sec-${s.key}`} className={`sec ${s.hidden ? 'hidden-sec' : ''}`}>
            <input className="sec-title" value={s.title} onChange={(e) => setSection(s.key, { title: e.target.value })} disabled={locked} aria-label="Título da seção" style={s.level === 2 ? { fontSize: 14, paddingLeft: 8 } : undefined} />
            {!locked && (
              <div className="sec-tools">
                {s.type !== 'identificacao' && <button className="btn ghost sm" title="Reescrever a seção com IA" onClick={() => setRewrite({ key: s.key, mode: 'section', original: s.content, instruction: '' })}><Wand2 size={15} /><span className="hide-mobile">Reescrever</span></button>}
                <button className="btn ghost sm" title="Reescrever o trecho selecionado" onMouseDown={(e) => e.preventDefault()} onClick={() => {
                  const ta = document.querySelector(`#sec-${s.key} textarea`);
                  const sel = ta ? s.content.slice(ta.selectionStart, ta.selectionEnd) : '';
                  if (!sel.trim()) return toast('Selecione um trecho do texto da seção primeiro.', 'err');
                  setRewrite({ key: s.key, mode: 'passage', original: sel, instruction: '', start: ta.selectionStart, end: ta.selectionEnd, base: s.content });
                }}><TextSelect size={15} /><span className="hide-mobile">Trecho</span></button>
                <button className="btn ghost sm" title={s.hidden ? 'Incluir no documento' : 'Não incluir no documento'} onClick={() => setSection(s.key, { hidden: !s.hidden })}>{s.hidden ? <Eye size={15} /> : <EyeOff size={15} />}</button>
                <span className="sec-move">
                  <button className="btn ghost sm" title="Mover para cima" disabled={idx === 0} onClick={() => moveSection(idx, -1)}><ArrowUp size={15} /></button>
                  <button className="btn ghost sm" title="Mover para baixo" disabled={idx === doc.sections.length - 1} onClick={() => moveSection(idx, 1)}><ArrowDown size={15} /></button>
                </span>
                <button className="btn ghost sm" title="Excluir seção" onClick={() => removeSection(s)}><Trash2 size={15} /></button>
              </div>
            )}
            <AutoTextarea className="sec-text" value={s.content} onChange={(v) => setSection(s.key, { content: v })} disabled={locked} minRows={2} aria-label={s.title} />
          </section>
          </div>
        ))}
        {!locked && <div className="add-sec" style={{ opacity: 1 }}><button className="btn ghost sm" onClick={() => addSection(doc.sections.length)}><Plus size={14} />Incluir seção no final</button></div>}
      </div>
      <p className="hint">Use **texto** para negrito e inicie a linha com "- " para itens de lista. A formatação final segue o modelo.</p>
      {rewrite && <RewriteModal rep={rep} rw={rewrite} onClose={() => setRewrite(null)} onAccept={(text) => {
        const sec = doc.sections.find((x) => x.key === rewrite.key);
        if (!sec) { setRewrite(null); return; }
        // Não sobrescreve em silêncio: se a seção mudou enquanto a IA trabalhava, pede para refazer.
        if ((rewrite.mode === 'section' && sec.content !== rewrite.original) || (rewrite.mode === 'passage' && sec.content !== rewrite.base)) {
          toast('O texto da seção mudou enquanto a IA trabalhava. Nada foi substituído; selecione o trecho de novo.', 'err');
          setRewrite(null); return;
        }
        const content = rewrite.mode === 'section' ? text : sec.content.slice(0, rewrite.start) + text + sec.content.slice(rewrite.end);
        setSection(rewrite.key, { content });
        setRewrite(null);
      }} />}
      {versions && <Versions rep={rep} onClose={() => setVersions(false)} locked={locked} onRestored={(r) => { setRep(r); setDoc(r.content); ver.current = r.content_version; setVersions(false); }} />}
    </div>
  );
}

const PRESETS = [
  ['redacao', 'Melhorar a redação', 'Melhorar a redação, mantendo o tom técnico'],
  ['tecnico', 'Mais técnica', 'Tornar a linguagem mais técnica, com terminologia de Terapia Ocupacional e Integração Sensorial'],
  ['gramatica', 'Corrigir gramática', 'Corrigir apenas erros gramaticais, de concordância e pontuação, sem mudar o restante'],
  ['clareza', 'Mais clareza', 'Deixar o texto mais claro e direto'],
  ['reorganizar', 'Reorganizar', 'Reorganizar a ordem das ideias para uma leitura mais lógica'],
  ['repeticoes', 'Reduzir repetições', 'Eliminar repetições de palavras e de ideias'],
  ['complementar', 'Complementar com os dados', ''],
];

function RewriteModal({ rep, rw, onClose, onAccept }) {
  const [instruction, setInstruction] = useState(rw.instruction);
  const [action, setAction] = useState('');
  const [out, setOut] = useState(null);
  const [busy, run] = useAction();
  const go = (act = action, instr = instruction) => run('rw', async () => setOut(await post(`/reports/${rep.id}/rewrite`, { mode: rw.mode, section_key: rw.key, text: rw.original, instruction: instr, action: act })));
  return (
    <Modal title={rw.mode === 'section' ? 'Reescrever seção' : 'Reescrever trecho'} onClose={onClose} size="lg" footer={<>
      <button className="btn ghost" onClick={onClose}>Cancelar</button>
      {out ? <button className="btn primary" onClick={() => onAccept(out.text)}><Check size={17} />Usar esta versão</button>
        : <button className="btn ai" onClick={() => go()} disabled={!!busy}>{busy ? <><Spinner />Reescrevendo…</> : <><Wand2 size={17} />Reescrever</>}</button>}
    </>}>
      {rw.mode === 'passage' && (
        <div className="rw-presets" role="group" aria-label="Ações rápidas">
          {PRESETS.map(([k, label, instr]) => (
            <button key={k} type="button" className={`chip ${action === k ? 'on' : ''}`} disabled={!!busy} onClick={() => { setAction(k); setInstruction(instr); setOut(null); go(k, instr); }}>{label}</button>
          ))}
        </div>
      )}
      {action === 'complementar' && <small className="muted">A IA só acrescenta o que estiver nos documentos, nos registros ou na sua complementação, e lista abaixo de onde veio cada acréscimo.</small>}
      <label className="field"><span className="label">Orientação</span>
        <input className="input" value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder={rw.mode === 'section' ? 'Ex.: mais concisa; detalhar a relação com a alimentação' : 'Ex.: linguagem mais clara para a escola'} onKeyDown={(e) => { if (e.key === 'Enter') go(); }} />
      </label>
      <div className="grid2" style={{ alignItems: 'start' }}>
        <div className="stack tight"><small><b>Atual</b></small><div className="excerpt pre">{rw.original || '(vazio)'}</div></div>
        <div className="stack tight"><small><b>Proposta</b></small>{out ? <AutoTextarea className="textarea" value={out.text} onChange={(v) => setOut({ ...out, text: v })} minRows={4} style={{ fontFamily: 'Georgia, serif' }} /> : <div className="excerpt muted">A proposta aparece aqui para você comparar antes de aceitar.</div>}</div>
      </div>
      {out?.notes?.length > 0 && <div className="banner ai"><ul style={{ margin: 0, paddingLeft: 18 }}>{out.notes.map((n, i) => <li key={i}>{n}</li>)}</ul></div>}
    </Modal>
  );
}

function Versions({ rep, onClose, onRestored, locked }) {
  const [list, setList] = useState(null);
  const [view, setView] = useState(null);
  const [busy, run] = useAction();
  useEffect(() => { get(`/reports/${rep.id}/versions`).then(setList).catch(() => setList([])); }, [rep.id]);
  return (
    <Modal title={view ? `Versão ${view.version_no} — ${view.reason}` : 'Histórico de versões'} onClose={onClose} size="lg" footer={view && <>
      <button className="btn ghost" onClick={() => setView(null)}>Voltar à lista</button>
      {!locked && <button className="btn primary" disabled={!!busy} onClick={() => run('r', async () => onRestored(await post(`/reports/${rep.id}/versions/${view.version_no}/restore`)), 'Versão restaurada. A versão anterior continua no histórico.')}>Restaurar esta versão</button>}
    </>}>
      {view ? (
        <div className="sheet" style={{ boxShadow: 'none' }}>
          <div className="doc-title">{view.content.title}</div>
          {view.content.sections.filter((s) => !s.hidden).map((s) => <div key={s.key} className="sec"><div className="sec-title">{s.title}</div><div className="stream">{s.content}</div></div>)}
        </div>
      ) : !list ? <Spinner label="Carregando…" /> : list.length ? (
        <div className="list">
          {list.map((v) => (
            <button key={v.version_no} className="list-item" style={{ border: 0, borderBottom: '1px solid var(--line)', background: 'none', textAlign: 'left', cursor: 'pointer', width: '100%' }} onClick={() => get(`/reports/${rep.id}/versions/${v.version_no}`).then(setView)}>
              <span className="badge pri">v{v.version_no}</span>
              <div className="grow"><div className="title">{v.reason}</div><small>{fmtDateTime(v.created_at)}{v.author ? ` · ${v.author}` : ''}</small></div>
            </button>
          ))}
        </div>
      ) : <p className="muted">Ainda não há versões. Elas são criadas a cada geração, aprovação, restauração ou quando você usa "Salvar versão".</p>}
    </Modal>
  );
}
