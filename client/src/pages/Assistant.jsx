import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Brain, TrendingDown, History, ListChecks, MessagesSquare, SlidersHorizontal, Trash2, Pencil, Check, Archive, RotateCcw, Plus, BellRing, Volume2 } from 'lucide-react';
import { get, post, put, del, fmtDateTime, fmtDate, todayISO } from '../api.js';
import { Field, Modal, AutoTextarea, Skeleton, Empty, useAction, useConfirm, useToast, Spinner } from '../ui.jsx';
import { useAssistant } from '../assistant/AssistantContext.jsx';
import AssistantPanel from '../assistant/AssistantPanel.jsx';
import { ptVoices, ttsSupported, sttSupported } from '../assistant/voice.js';

const TABS = [['memoria', 'Memória', Brain], ['aprendizado', 'Aprendizado', TrendingDown], ['acoes', 'Ações', History], ['tarefas', 'Tarefas e lembretes', ListChecks], ['conversas', 'Conversas', MessagesSquare], ['ajustes', 'Ajustes', SlidersHorizontal]];

export default function AssistantPage() {
  const loc = useLocation();
  const [tab, setTab] = useState(() => loc.hash.slice(1) || 'memoria');
  useEffect(() => { if (loc.hash.slice(1)) setTab(loc.hash.slice(1)); }, [loc.hash]);
  useEffect(() => { history.replaceState(null, '', `#${tab}`); }, [tab]);
  const as = useAssistant();
  return (
    <div className="as-page">
      <section className="card as-stage"><AssistantPanel big /></section>
      <section>
        <div className="tabs">{TABS.map(([k, l, Icon]) => <button key={k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}><Icon size={16} />{l}</button>)}</div>
        {tab === 'memoria' && <Memory />}
        {tab === 'aprendizado' && <Learning />}
        {tab === 'acoes' && <Actions />}
        {tab === 'tarefas' && <Tasks />}
        {tab === 'conversas' && <Conversations />}
        {tab === 'ajustes' && as.settings && <Settings />}
      </section>
    </div>
  );
}

function useRefresh(what, fn) {
  useEffect(() => { const h = (e) => { if (!what || e.detail === what) fn(); }; window.addEventListener('to:refresh', h); return () => window.removeEventListener('to:refresh', h); }, [what, fn]);
}

// ---------------- Memória ----------------
const SRC = { conversa: 'pedido na conversa', manual: 'criada por você', edicao_relatorio: 'aprendida das suas edições', feedback: 'aprendida do seu feedback' };
function Memory() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(false);
  const [versions, setVersions] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();
  const load = () => get('/assistant/memories').then(setData).catch((e) => toast(e, 'err'));
  useEffect(() => { load(); }, []); // eslint-disable-line
  useRefresh('memories', load);
  if (!data) return <div className="card"><Skeleton /></div>;
  const upd = async (m, patch) => { try { await put(`/assistant/memories/${m.id}`, patch); load(); } catch (e) { toast(e, 'err'); } };
  const proposals = data.items.filter((m) => m.status === 'proposta');
  const active = data.items.filter((m) => m.status === 'ativa');
  const archived = data.items.filter((m) => m.status === 'arquivada');
  const label = (m) => data.categories[m.scope]?.[m.category] || m.category;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="banner">A memória guarda suas preferências e o funcionamento da clínica — nunca dados clínicos de crianças, que ficam nos prontuários. Tudo é versionado e reversível.</div>
      {proposals.length > 0 && (
        <section className="card stack">
          <h2>Aguardando sua confirmação</h2>
          {proposals.map((m) => (
            <div key={m.id} className="proposal">
              <div className="row"><span className="badge">{label(m)}</span><small className="muted">{SRC[m.source] || m.source} · observado {m.occurrences}×</small></div>
              <b>{m.text}</b>
              <div className="row"><button className="btn primary sm" onClick={() => upd(m, { status: 'ativa' })}><Check size={15} />Confirmar</button><MemEdit m={m} onSaved={load} /><button className="btn ghost sm" onClick={() => upd(m, { status: 'arquivada' })}>Descartar</button></div>
            </div>
          ))}
        </section>
      )}
      <section className="card">
        <div className="card-head"><h2>Preferências e conhecimentos ativos</h2><button className="btn sm" onClick={() => setForm(true)}><Plus size={15} />Adicionar</button></div>
        {active.length ? ['terapeuta', 'conhecimento'].map((sc) => {
          const items = active.filter((m) => m.scope === sc);
          if (!items.length) return null;
          return (
            <div key={sc} className="stack tight" style={{ marginBottom: 14 }}>
              <h3>{sc === 'terapeuta' ? 'Sobre você e seu jeito de trabalhar' : 'Conhecimento da clínica'}</h3>
              {items.map((m) => (
                <div key={m.id} className="list-item" style={{ alignItems: 'flex-start' }}>
                  <div className="grow"><div>{m.text}</div><small className="muted">{label(m)} · {SRC[m.source] || m.source} · v{m.version}{m.occurrences > 1 ? ` · reforçada ${m.occurrences}×` : ''}</small></div>
                  <div className="row nowrap">
                    <MemEdit m={m} onSaved={load} icon />
                    <button className="icon-btn sm" title="Histórico de versões" aria-label="Histórico de versões" onClick={() => get(`/assistant/memories/${m.id}/versions`).then((v) => setVersions({ m, v }))}><History size={15} /></button>
                    <button className="icon-btn sm" title="Desativar" aria-label="Desativar" onClick={() => upd(m, { status: 'arquivada' })}><Archive size={15} /></button>
                    <button className="icon-btn sm" title="Excluir" aria-label="Excluir" onClick={async () => { if (await confirm({ title: 'Excluir memória', message: m.text, danger: true, confirmLabel: 'Excluir' })) { await del(`/assistant/memories/${m.id}`); load(); } }}><Trash2 size={15} /></button>
                  </div>
                </div>
              ))}
            </div>
          );
        }) : <Empty icon={Brain} title="Nada aprendido ainda"><p>Diga, por exemplo: "prefiro conclusões mais objetivas". As edições que você faz nos relatórios também geram propostas.</p></Empty>}
      </section>
      {archived.length > 0 && (
        <details className="card"><summary style={{ cursor: 'pointer' }}><b>Desativadas ({archived.length})</b></summary>
          {archived.map((m) => <div key={m.id} className="list-item"><div className="grow muted">{m.text}</div><button className="btn ghost sm" onClick={() => upd(m, { status: 'ativa' })}>Reativar</button><button className="icon-btn sm" aria-label="Excluir" onClick={async () => { await del(`/assistant/memories/${m.id}`); load(); }}><Trash2 size={15} /></button></div>)}
        </details>
      )}
      {form && <NewMemory cats={data.categories} onClose={() => setForm(false)} onSaved={() => { setForm(false); load(); }} />}
      {versions && (
        <Modal title="Histórico da memória" onClose={() => setVersions(null)}>
          {versions.v.map((v) => (
            <div key={v.version_no} className="list-item" style={{ alignItems: 'flex-start' }}>
              <span className="badge pri">v{v.version_no}</span>
              <div className="grow"><div>{v.text}</div><small className="muted">{fmtDateTime(v.created_at)} · {v.changed_by} · {v.reason} · {v.status}</small></div>
              {v.version_no !== versions.m.version && <button className="btn ghost sm" onClick={async () => { await post(`/assistant/memories/${versions.m.id}/versions/${v.version_no}/restore`); setVersions(null); load(); toast('Versão restaurada.'); }}><RotateCcw size={14} />Restaurar</button>}
            </div>
          ))}
        </Modal>
      )}
    </div>
  );
}

function MemEdit({ m, onSaved, icon }) {
  const [open, setOpen] = useState(false);
  const [t, setT] = useState(m.text);
  const toast = useToast();
  return (
    <>
      {icon ? <button className="icon-btn sm" onClick={() => setOpen(true)} aria-label="Editar" title="Editar"><Pencil size={15} /></button> : <button className="btn sm" onClick={() => setOpen(true)}><Pencil size={15} />Editar</button>}
      {open && <Modal title="Editar memória" onClose={() => setOpen(false)} footer={<><button className="btn ghost" onClick={() => setOpen(false)}>Cancelar</button><button className="btn primary" onClick={async () => { try { await put(`/assistant/memories/${m.id}`, { text: t, ...(m.status === 'proposta' ? { status: 'ativa' } : {}) }); setOpen(false); onSaved(); } catch (e) { toast(e, 'err'); } }}>{m.status === 'proposta' ? 'Salvar e confirmar' : 'Salvar'}</button></>}>
        <AutoTextarea value={t} onChange={setT} minRows={3} />
      </Modal>}
    </>
  );
}

function NewMemory({ cats, onClose, onSaved }) {
  const [f, setF] = useState({ scope: 'terapeuta', category: 'escrita', text: '' });
  const [busy, run] = useAction();
  return (
    <Modal title="Nova memória" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancelar</button><button className="btn primary" disabled={f.text.trim().length < 5 || !!busy} onClick={() => run('s', async () => { await post('/assistant/memories', f); onSaved(); }, 'Memória salva.')}>Salvar</button></>}>
      <div className="grid2">
        <Field label="Tipo"><select className="select" value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value, category: Object.keys(cats[e.target.value])[0] })}><option value="terapeuta">Sobre mim / meu jeito de trabalhar</option><option value="conhecimento">Funcionamento da clínica</option></select></Field>
        <Field label="Categoria"><select className="select" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{Object.entries(cats[f.scope]).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      </div>
      <Field label="O que a assistente deve lembrar" hint="Escreva como instrução geral, sem dados de crianças."><AutoTextarea value={f.text} onChange={(v) => setF({ ...f, text: v })} minRows={3} placeholder="Ex.: Nas conclusões, relacionar cada achado sensorial a uma atividade do cotidiano." /></Field>
    </Modal>
  );
}

// ---------------- Aprendizado ----------------
const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
function Learning() {
  const [d, setD] = useState(null);
  useEffect(() => { get('/assistant/learning').then(setD).catch(() => setD({ error: true })); }, []);
  if (!d) return <div className="card"><Skeleton /></div>;
  const max = Math.max(0.01, ...d.monthly.map((m) => m.average));
  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="grid3">
        <div className="card stat"><b>{d.reports_measured}</b><span>relatórios medidos</span></div>
        <div className="card stat"><b>{pct(d.average_edit)}</b><span>do texto gerado editado, em média</span></div>
        <div className="card stat"><b>{d.events.filter((e) => e.status === 'processado').length}</b><span>análises de aprendizado</span></div>
      </div>
      <section className="card">
        <h2>Quanto você precisou editar, por mês</h2>
        <p className="hint" style={{ margin: '4px 0 12px' }}>Proporção de palavras alteradas entre o texto gerado e a versão aprovada. Quanto menor, mais a redação já sai no seu jeito.</p>
        {d.monthly.length ? <div className="stack tight">{d.monthly.map((m) => (
          <div key={m.month} className="row nowrap"><span style={{ width: 70 }} className="nowrap">{m.month.split('-').reverse().join('/')}</span>
            <div className="progress" style={{ flex: 1, height: 12 }}><i style={{ width: `${(m.average / max) * 100}%`, background: 'var(--ai)' }} /></div>
            <b style={{ width: 52, textAlign: 'right' }}>{pct(m.average)}</b><small className="muted" style={{ width: 70 }}>{m.n} relat.</small></div>
        ))}</div> : <p className="muted">Aprove relatórios gerados pela IA para começar a medir.</p>}
      </section>
      <section className="card">
        <h2>Efeito de cada preferência</h2>
        <p className="hint" style={{ margin: '4px 0 12px' }}>Edição média nos relatórios gerados antes e depois de cada preferência entrar em uso.</p>
        {d.perMemory.length ? <div className="scroll"><table className="tbl"><thead><tr><th>Preferência</th><th className="right">Antes</th><th className="right">Depois</th></tr></thead>
          <tbody>{d.perMemory.map((m) => <tr key={m.id}><td>{m.text}</td><td className="right nowrap">{pct(m.before)} <small className="muted">({m.n_before})</small></td><td className="right nowrap">{pct(m.after)} <small className="muted">({m.n_after})</small></td></tr>)}</tbody></table></div>
          : <p className="muted">Nenhuma preferência ativa ainda.</p>}
      </section>
      <section className="card">
        <h2>Últimas análises</h2>
        {d.events.length ? d.events.map((e) => (
          <div key={e.id} className="list-item"><div className="grow"><b>{e.kind === 'feedback' ? 'Feedback em conversa' : 'Edições em relatório aprovado'}</b><br /><small className="muted">{fmtDateTime(e.created_at)} · {e.status}{e.result?.applied ? ` · ${e.result.applied.filter((x) => x.action).map((x) => x.action).join(', ') || 'nada generalizável'}` : ''}</small></div></div>
        )) : <p className="muted">Nenhuma ainda.</p>}
      </section>
    </div>
  );
}

// ---------------- Ações ----------------
const ST = { executada: 'aprovado', confirmada: 'aprovado', pendente: 'em_revisao', cancelada: '', falhou: 'err', expirada: '' };
function Actions() {
  const [list, setList] = useState(null);
  useEffect(() => { get('/assistant/actions').then(setList).catch(() => setList([])); }, []);
  if (!list) return <div className="card"><Skeleton /></div>;
  return (
    <section className="card">
      <p className="ink2" style={{ marginBottom: 10 }}>Tudo o que a assistente fez ou preparou. Nível 1: consultas · 2: rascunhos e organização · 3: exige sua confirmação.</p>
      {list.length ? <div className="scroll"><table className="tbl"><thead><tr><th>Quando</th><th>Ação</th><th>Nível</th><th>Situação</th><th>Detalhe</th></tr></thead>
        <tbody>{list.map((a) => <tr key={a.id}><td className="nowrap">{fmtDateTime(a.created_at)}</td><td>{a.label || a.tool}</td><td>{a.level}</td><td><span className={`badge ${ST[a.status]}`}>{a.status}</span>{a.confirmed_via ? <small className="muted"> por {a.confirmed_via}</small> : ''}</td><td><small>{a.summary || ''}{a.error ? ` — ${a.error}` : ''}</small></td></tr>)}</tbody></table></div>
        : <Empty icon={History} title="Nenhuma ação ainda" />}
    </section>
  );
}

// ---------------- Tarefas e lembretes ----------------
function Tasks() {
  const [d, setD] = useState(null);
  const [t, setT] = useState({ title: '', due: '' });
  const [rm, setRm] = useState({ text: '', when: '', recurrence: 'nenhuma' });
  const [busy, run] = useAction();
  const load = () => get('/assistant/tasks').then(setD).catch(() => {});
  useEffect(() => { load(); }, []);
  useRefresh('tasks', load);
  if (!d) return <div className="card"><Skeleton /></div>;
  return (
    <div className="grid2" style={{ alignItems: 'start' }}>
      <section className="card stack">
        <h2>Tarefas</h2>
        <div className="row nowrap"><input className="input" placeholder="Nova tarefa" value={t.title} onChange={(e) => setT({ ...t, title: e.target.value })} /><input className="input" type="date" style={{ width: 160 }} value={t.due} onChange={(e) => setT({ ...t, due: e.target.value })} aria-label="Prazo" />
          <button className="btn primary" disabled={!t.title.trim() || !!busy} onClick={() => run('t', async () => { await post('/assistant/tasks', { title: t.title, due: t.due || null }); setT({ title: '', due: '' }); load(); })} aria-label="Adicionar tarefa"><Plus size={17} /></button></div>
        {d.tasks.length ? d.tasks.map((x) => (
          <label key={x.id} className="check" style={{ borderBottom: '1px solid var(--line)', paddingBottom: 8 }}>
            <input type="checkbox" checked={x.status === 'concluida'} onChange={() => put(`/assistant/tasks/${x.id}`, { status: x.status === 'concluida' ? 'aberta' : 'concluida' }).then(load)} />
            <span style={{ flex: 1 }}>{x.title}<br /><small className="muted">{x.due_at ? `prazo ${fmtDate(x.due_at)}` : 'sem prazo'}{x.origin === 'assistente' ? ' · criada pela assistente' : ''}</small></span>
            <button className="icon-btn sm" onClick={(e) => { e.preventDefault(); del(`/assistant/tasks/${x.id}`).then(load); }} aria-label="Excluir tarefa"><Trash2 size={15} /></button>
          </label>
        )) : <p className="muted">Nenhuma tarefa aberta.</p>}
      </section>
      <section className="card stack">
        <h2 className="row"><BellRing size={19} />Lembretes</h2>
        <input className="input" placeholder="Lembrar de…" value={rm.text} onChange={(e) => setRm({ ...rm, text: e.target.value })} />
        <div className="row nowrap"><input className="input" type="datetime-local" value={rm.when} onChange={(e) => setRm({ ...rm, when: e.target.value })} aria-label="Quando" />
          <select className="select" style={{ width: 150 }} value={rm.recurrence} onChange={(e) => setRm({ ...rm, recurrence: e.target.value })} aria-label="Recorrência"><option value="nenhuma">Uma vez</option><option value="diaria">Todo dia</option><option value="semanal">Toda semana</option><option value="mensal">Todo mês</option></select>
          <button className="btn primary" disabled={!rm.text.trim() || !rm.when || !!busy} onClick={() => run('r', async () => { await post('/assistant/reminders', rm); setRm({ text: '', when: '', recurrence: 'nenhuma' }); load(); }, 'Lembrete criado.')} aria-label="Adicionar lembrete"><Plus size={17} /></button></div>
        {d.reminders.length ? d.reminders.map((x) => (
          <div key={x.id} className="list-item"><div className="grow">{x.text}<br /><small className="muted">{fmtDateTime(x.due_at)}{x.recurrence !== 'nenhuma' ? ` · ${x.recurrence}` : ''}</small></div>
            <button className="btn ghost sm" onClick={() => post(`/assistant/reminders/${x.id}/done`).then(load)}><Check size={14} />Feito</button>
            <button className="icon-btn sm" onClick={() => del(`/assistant/reminders/${x.id}`).then(load)} aria-label="Excluir lembrete"><Trash2 size={15} /></button></div>
        )) : <p className="muted">Nenhum lembrete. Diga, por exemplo: "me lembre amanhã às 8h de ligar para a escola".</p>}
      </section>
    </div>
  );
}

// ---------------- Conversas ----------------
function Conversations() {
  const as = useAssistant();
  const [list, setList] = useState(null);
  const confirm = useConfirm();
  const load = () => get('/assistant/conversations').then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, [as.conv]); // eslint-disable-line
  if (!list) return <div className="card"><Skeleton /></div>;
  return (
    <section className="card">
      <div className="card-head"><h2>Histórico de conversas</h2><button className="btn sm" onClick={as.newConversation}><Plus size={15} />Nova conversa</button></div>
      {list.length ? list.map((c) => (
        <div key={c.id} className="list-item">
          <MessagesSquare size={18} className="muted" />
          <button className="grow" style={{ background: 'none', border: 0, textAlign: 'left', cursor: 'pointer', padding: 0 }} onClick={() => as.openConversation(c.id)}>
            <div className="title">{c.title}{c.id === as.conv && <span className="badge pri" style={{ marginLeft: 6 }}>atual</span>}</div><small className="muted">{fmtDateTime(c.updated_at)} · {c.messages} mensagens</small>
          </button>
          <button className="icon-btn sm" aria-label="Excluir conversa" onClick={async () => { if (await confirm({ title: 'Excluir conversa', message: c.title, danger: true, confirmLabel: 'Excluir' })) { await del(`/assistant/conversations/${c.id}`); if (c.id === as.conv) as.newConversation(); load(); } }}><Trash2 size={15} /></button>
        </div>
      )) : <Empty icon={MessagesSquare} title="Nenhuma conversa ainda" />}
    </section>
  );
}

// ---------------- Ajustes ----------------
function Settings() {
  const as = useAssistant();
  const [s, setS] = useState(() => JSON.parse(JSON.stringify(as.settings.assistant)));
  const [voices, setVoices] = useState(ptVoices());
  const [busy, run] = useAction();
  useEffect(() => { if (!ttsSupported()) return; const h = () => setVoices(ptVoices()); speechSynthesis.addEventListener?.('voiceschanged', h); return () => speechSynthesis.removeEventListener?.('voiceschanged', h); }, []);
  const set = (sec, k, v) => setS((x) => (sec ? { ...x, [sec]: { ...x[sec], [k]: v } } : { ...x, [k]: v }));
  const save = () => run('s', async () => { await put('/system/settings', { assistant: s }); await as.reloadSettings(); }, 'Ajustes salvos.');
  const vi = as.voiceInfo;
  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="card stack">
        <h2>Identidade</h2>
        <div className="grid2">
          <Field label="Nome da assistente" hint="Também é a palavra de ativação na conversa contínua."><input className="input" value={s.name} onChange={(e) => set(null, 'name', e.target.value)} /></Field>
          <Field label="Como ela chama você"><input className="input" value={s.addressAs} onChange={(e) => set(null, 'addressAs', e.target.value)} placeholder="Ex.: Bia, Dra. Beatriz" /></Field>
          <Field label="Tom na conversa"><select className="select" value={s.formality} onChange={(e) => set(null, 'formality', Number(e.target.value))}><option value={0}>Descontraído</option><option value={1}>Equilibrado</option><option value={2}>Formal</option></select></Field>
          <Field label="Humor"><select className="select" value={s.humor} onChange={(e) => set(null, 'humor', Number(e.target.value))}><option value={0}>Nenhum</option><option value={1}>Sutil</option><option value={2}>Leve</option></select></Field>
        </div>
        <small className="muted">Em avaliações, prontuários e relatórios ela sempre assume o registro técnico, independentemente do tom.</small>
      </section>
      <section className="card stack">
        <h2 className="row"><Volume2 size={19} />Voz</h2>
        <div className="grid2">
          <Field label="Reconhecimento de fala" hint={s.voice.stt === 'browser' ? 'No Chrome e no Edge, o áudio é processado pelo serviço do navegador (Google/Microsoft), salvo quando o reconhecimento no dispositivo estiver disponível.' : 'O áudio de cada fala é enviado ao servidor e transcrito pela OpenAI.'}>
            <select className="select" value={s.voice.stt} onChange={(e) => set('voice', 'stt', e.target.value)}>
              <option value="browser" disabled={!sttSupported()}>Do navegador{!sttSupported() ? ' (indisponível aqui)' : ''}</option>
              <option value="server" disabled={!vi.server_stt}>Do servidor (OpenAI){!vi.server_stt ? ' — não configurado' : ''}</option>
            </select>
          </Field>
          <Field label="Voz da assistente">
            <select className="select" value={s.voice.tts} onChange={(e) => set('voice', 'tts', e.target.value)}>
              <option value="browser">Do dispositivo/navegador</option><option value="server" disabled={!vi.server_tts}>Do servidor ({vi.tts_provider || 'não configurado'})</option><option value="off">Sem voz (só texto)</option>
            </select>
          </Field>
          {s.voice.tts === 'browser' && <Field label="Voz do dispositivo" hint="“No dispositivo” = o texto não sai do aparelho para ser falado.">
            <select className="select" value={s.voice.browserVoice} onChange={(e) => set('voice', 'browserVoice', e.target.value)}>
              <option value="">Automática (pt-BR{s.voice.preferLocal ? ', no dispositivo' : ''})</option>
              {voices.map((v) => <option key={v.name} value={v.name}>{v.name} — {v.lang} {v.localService ? '(no dispositivo)' : '(online)'}</option>)}
            </select>
          </Field>}
          {s.voice.tts === 'server' && vi.tts_provider === 'openai' && <Field label="Voz do servidor"><select className="select" value={s.voice.serverVoice} onChange={(e) => set('voice', 'serverVoice', e.target.value)}>{vi.voices.map((v) => <option key={v}>{v}</option>)}</select></Field>}
          <Field label={`Velocidade: ${s.voice.rate.toFixed(2)}×`}><input type="range" min="0.7" max="1.5" step="0.05" value={s.voice.rate} onChange={(e) => set('voice', 'rate', Number(e.target.value))} /></Field>
          <Field label={`Volume: ${Math.round(s.voice.volume * 100)}%`}><input type="range" min="0" max="1" step="0.05" value={s.voice.volume} onChange={(e) => set('voice', 'volume', Number(e.target.value))} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={s.voice.preferLocal} onChange={(e) => set('voice', 'preferLocal', e.target.checked)} /><span>Preferir processamento no próprio dispositivo quando disponível</span></label>
        <div className="row"><button className="btn sm" onClick={async () => { await put('/system/settings', { assistant: s }); await as.reloadSettings(); as.speaker.stop(); setTimeout(() => as.speaker.enqueue(`Olá${s.addressAs ? `, ${s.addressAs}` : ''}. Aqui é ${s.name}. Esta é a minha voz com a velocidade e o volume escolhidos.`), 150); }}>Testar voz</button></div>
      </section>
      <section className="card stack">
        <h2>Conversa contínua</h2>
        <label className="check"><input type="checkbox" checked={s.continuous.wakeWord} onChange={(e) => set('continuous', 'wakeWord', e.target.checked)} /><span>Responder só quando chamada pelo nome (“{s.name}, …”). Logo após uma resposta, dá para continuar sem repetir o nome.</span></label>
        <div className="grid2">
          <Field label="Janela para continuar sem o nome (segundos)"><input className="input" type="number" min={0} max={60} value={s.continuous.followUpSeconds} onChange={(e) => set('continuous', 'followUpSeconds', Number(e.target.value))} /></Field>
          <Field label="Desligar após inatividade (minutos)"><input className="input" type="number" min={1} max={120} value={s.continuous.autoOffMinutes} onChange={(e) => set('continuous', 'autoOffMinutes', Number(e.target.value))} /></Field>
        </div>
        <small className="muted">Nada é gravado: o microfone só fica ativo enquanto o modo estiver ligado (indicador vermelho), pausa enquanto a assistente fala e desliga com Esc. Falas sem o nome são descartadas sem serem enviadas à IA.</small>
      </section>
      <section className="card stack">
        <h2>Proatividade</h2>
        <label className="check"><input type="checkbox" checked={s.proactive.briefing} onChange={(e) => set('proactive', 'briefing', e.target.checked)} /><span>Resumo do dia na primeira abertura</span></label>
        <label className="check"><input type="checkbox" checked={s.proactive.spokenGreeting} onChange={(e) => set('proactive', 'spokenGreeting', e.target.checked)} /><span>Falar o resumo do dia em voz alta</span></label>
        <label className="check"><input type="checkbox" checked={s.proactive.browserNotifications} onChange={async (e) => { const v = e.target.checked; if (v && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission(); set('proactive', 'browserNotifications', v); }} /><span>Notificações do navegador para lembretes, tarefas, reavaliações e revisões (com a plataforma aberta)</span></label>
        <div className="grid4">
          <Field label="Silêncio a partir de"><input className="input" type="time" value={s.proactive.quietStart} onChange={(e) => set('proactive', 'quietStart', e.target.value)} /></Field>
          <Field label="até"><input className="input" type="time" value={s.proactive.quietEnd} onChange={(e) => set('proactive', 'quietEnd', e.target.value)} /></Field>
          <Field label="Máximo por dia"><input className="input" type="number" min={0} max={50} value={s.proactive.maxPerDay} onChange={(e) => set('proactive', 'maxPerDay', Number(e.target.value))} /></Field>
          <Field label="Avisar reavaliação com (dias)"><input className="input" type="number" min={1} max={120} value={s.proactive.reassessmentDays} onChange={(e) => set('proactive', 'reassessmentDays', Number(e.target.value))} /></Field>
        </div>
        <small className="muted">Para a assistente sugerir registros de evolução, preencha a agenda de atendimentos no cadastro de cada criança.</small>
      </section>
      <section className="card stack">
        <h2>Aprendizado e privacidade</h2>
        <label className="check"><input type="checkbox" checked={s.learning.fromEdits} onChange={(e) => set('learning', 'fromEdits', e.target.checked)} /><span>Aprender com as edições que faço nos relatórios antes de aprovar</span></label>
        <Field label="Ativar padrões sem pedir confirmação"><select className="select" value={s.learning.autoApplyAfter} onChange={(e) => set('learning', 'autoApplyAfter', Number(e.target.value))} style={{ maxWidth: 380 }}><option value={0}>Nunca — sempre pedir minha confirmação</option><option value={3}>Após 3 ocorrências do mesmo padrão</option><option value={5}>Após 5 ocorrências</option></select></Field>
        <label className="check"><input type="checkbox" checked={s.pseudonymizeNames} onChange={(e) => set(null, 'pseudonymizeNames', e.target.checked)} /><span>Trocar nomes de crianças e responsáveis por marcadores antes de enviar a conversa à IA (recomendado)</span></label>
        <small className="muted">A memória nunca guarda dados clínicos de crianças, e as ações de nível 3 sempre exigem sua confirmação, independentemente destes ajustes.</small>
      </section>
      <div className="row" style={{ justifyContent: 'flex-end', position: 'sticky', bottom: 12 }}><button className="btn primary" onClick={save} disabled={!!busy} style={{ boxShadow: 'var(--shadow)' }}>{busy ? <Spinner /> : 'Salvar ajustes'}</button></div>
    </div>
  );
}
