// Aba "Questionários" no cadastro da criança: seleção das avaliações para os responsáveis, revisão, link seguro e acompanhamento.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ClipboardList, Send, Copy, MessageCircle, Mail, RefreshCw, Ban, Download, CheckCircle2, ChevronLeft } from 'lucide-react';
import { get, post, download, fmtDateTime } from '../api.js';
import { Modal, Field, Empty, Skeleton, Spinner, useToast, useConfirm } from '../ui.jsx';
import { REQ_STATUS, RESP_STATUS } from '../pages/Forms.jsx';

export default function PatientForms({ p }) {
  const [list, setList] = useState(null);
  const [sel, setSel] = useState(false);
  const [link, setLink] = useState(null);
  const toast = useToast();
  const confirm = useConfirm();
  const load = () => get(`/forms/patients/${p.id}/requests`).then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, [p.id]); // eslint-disable-line
  const resend = async (r) => {
    if (!(await confirm({ title: 'Gerar novo link', message: 'Um novo link será criado e o anterior deixará de funcionar. As respostas já salvas são mantidas.', confirmLabel: 'Gerar novo link' }))) return;
    try { const x = await post(`/forms/requests/${r.id}/resend`); setLink({ ...x, forms: r.forms.map((f) => f.name) }); load(); } catch (e) { toast(e, 'err'); }
  };
  const revoke = async (r) => {
    if (!(await confirm({ title: 'Desativar link', danger: true, message: 'Os responsáveis não conseguirão mais abrir este link. As respostas já enviadas continuam guardadas. Você pode gerar um novo link depois.', confirmLabel: 'Desativar' }))) return;
    try { await post(`/forms/requests/${r.id}/revoke`); toast('Link desativado.'); load(); } catch (e) { toast(e, 'err'); }
  };
  return (
    <div className="stack">
      <section className="card">
        <div className="card-head">
          <h2 className="row"><ClipboardList size={19} />Questionários para os responsáveis</h2>
          <button className="btn primary" onClick={() => setSel(true)}><Send size={17} />Selecionar avaliações para os responsáveis</button>
        </div>
        {!list ? <Skeleton /> : !list.length ? <Empty icon={ClipboardList} title="Nenhum questionário enviado">Selecione quais avaliações da biblioteca esta família deve responder. Só as selecionadas aparecem para os responsáveis.</Empty> : (
          <div className="stack">
            {list.map((r) => (
              <div key={r.id} className="card flat stack tight" style={{ background: 'var(--panel-2)' }}>
                <div className="row between">
                  <div>
                    <b>Envio de {fmtDateTime(r.created_at)}</b> <span className={`badge ${r.status === 'concluido' ? 'aprovado' : r.status === 'revogado' || r.expired ? 'err' : 'em_revisao'}`}>{r.expired && r.status !== 'revogado' && r.status !== 'concluido' ? 'Link expirado' : REQ_STATUS[r.status]}</span>
                    <div><small className="muted">{r.access_count ? `Aberto ${r.access_count} vez(es) · último acesso ${fmtDateTime(r.last_activity_at)}` : 'Ainda não aberto'} · válido até {fmtDateTime(r.expires_at)}{r.respondent?.name ? ` · respondendo: ${r.respondent.name}${r.respondent.relation ? ` (${r.respondent.relation})` : ''}` : ''}{r.consent ? ` · ciência LGPD em ${fmtDateTime(r.consent.at)}` : ''}</small></div>
                  </div>
                  <div className="row">
                    <button className="btn sm" onClick={() => resend(r)}><RefreshCw size={15} />{r.status === 'revogado' || r.expired ? 'Gerar novo link' : 'Reenviar (novo link)'}</button>
                    {r.status !== 'revogado' && <button className="btn sm ghost" onClick={() => revoke(r)}><Ban size={15} />Desativar link</button>}
                    <button className="btn sm ghost" onClick={() => download(`/forms/requests/${r.id}/zip`).catch((e) => toast(e, 'err'))}><Download size={15} />ZIP completo</button>
                  </div>
                </div>
                <div className="list">
                  {r.forms.map((f) => (
                    <Link key={f.response_id} to={`/questionarios/respostas/${f.response_id}`} className="list-item">
                      <div className="grow">
                        <div className="title">{f.code} · {f.name} <small className="muted">v{f.version}</small></div>
                        <small className="muted">{RESP_STATUS[f.status]} · {f.answered}/{f.questions} respondidas{f.submitted_at ? ` · enviado em ${fmtDateTime(f.submitted_at)}` : ''}{f.edits ? ` · ${f.edits} correção(ões) suas` : ''}{f.openClarifications ? ` · ${f.openClarifications} esclarecimento(s) aguardando` : ''}</small>
                        <div className="pf-bar" style={{ marginTop: 6, maxWidth: 320 }}><i style={{ width: `${f.questions ? Math.round((f.answered / f.questions) * 100) : 0}%` }} /></div>
                      </div>
                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                        {f.issues > 0 && <span className="badge rascunho">{f.issues} ponto(s) de atenção</span>}
                        {f.output ? <span className={`badge aud-${f.output.audit_status}`}>{f.output.statusLabel}{f.output.approved_at ? ' ✓' : ''}</span> : f.status === 'concluido' ? <span className="badge pri">Pronto para preencher o documento</span> : null}
                      </div>
                    </Link>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
      {sel && <SelectForms p={p} onClose={() => setSel(false)} onCreated={(x) => { setSel(false); setLink(x); load(); }} />}
      {link && <LinkModal p={p} link={link} onClose={() => setLink(null)} />}
    </div>
  );
}

function SelectForms({ p, onClose, onCreated }) {
  const [avail, setAvail] = useState(null);
  const [picked, setPicked] = useState([]);
  const [step, setStep] = useState(1);
  const [respondent, setRespondent] = useState(() => { const g = (p.guardians || [])[0]; return { name: g?.name || '', relation: g?.relation || '' }; });
  const [days, setDays] = useState(30);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { get('/forms/available').then(setAvail).catch(() => setAvail([])); }, []);
  const chosen = (avail || []).filter((a) => picked.includes(a.version_id));
  const total = chosen.reduce((s, a) => s + a.questions, 0);
  const toggle = (id) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const create = async () => {
    setBusy(true);
    try { const r = await post(`/forms/patients/${p.id}/requests`, { versionIds: picked, respondent, days: Number(days) || 30, message }); onCreated({ ...r, forms: chosen.map((c) => c.name) }); } catch (e) { toast(e, 'err'); setBusy(false); }
  };
  return (
    <Modal size="lg" title={step === 1 ? 'Selecionar avaliações para os responsáveis' : 'Revisão antes de gerar o link'} onClose={onClose} footer={step === 1 ? <>
      <span className="muted" style={{ marginRight: 'auto' }}>{picked.length} selecionada(s) · {total} perguntas</span>
      <button className="btn ghost" onClick={onClose}>Cancelar</button>
      <button className="btn primary" disabled={!picked.length} onClick={() => setStep(2)}>Revisar</button>
    </> : <>
      <button className="btn ghost" style={{ marginRight: 'auto' }} onClick={() => setStep(1)}><ChevronLeft size={16} />Adicionar ou remover avaliações</button>
      <button className="btn primary" disabled={busy || !picked.length} onClick={create}>{busy ? <Spinner label="Gerando…" /> : <><Send size={16} />Gerar link seguro</>}</button>
    </>}>
      {step === 1 ? (
        !avail ? <Skeleton /> : !avail.length ? <Empty icon={ClipboardList} title="Nenhum documento aprovado na biblioteca">Adicione e confira os documentos em <Link to="/questionarios#biblioteca">Questionários › Biblioteca</Link>.</Empty> : (
          <div className="stack tight">
            <p className="muted" style={{ margin: 0 }}>Nenhuma avaliação vem marcada: escolha exatamente o que esta família deve responder.</p>
            {avail.map((a) => (
              <label key={a.version_id} className={`fq-sel ${picked.includes(a.version_id) ? 'on' : ''}`}>
                <input type="checkbox" checked={picked.includes(a.version_id)} onChange={() => toggle(a.version_id)} />
                <div className="grow"><b>{a.name}</b><div><small className="muted">{a.code} · versão {a.version} · {a.questions} perguntas{a.description ? ` · ${a.description}` : ''}</small></div></div>
              </label>
            ))}
          </div>
        )
      ) : (
        <div className="stack">
          <div className="grid2">
            <div className="card flat"><small className="muted">Criança</small><div><b>{p.name || p.identifier}</b></div>{p.age && <small className="muted">{p.age}</small>}</div>
            <div className="card flat"><small className="muted">Responsáveis cadastrados</small><div>{(p.guardians || []).filter((g) => g.name).map((g, i) => <div key={i}>{g.name}{g.relation ? ` (${g.relation})` : ''}</div>)}{!(p.guardians || []).some((g) => g.name) && <span className="muted">Nenhum cadastrado</span>}</div></div>
          </div>
          <div className="card flat stack tight">
            <b>Avaliações que serão enviadas ({chosen.length})</b>
            {chosen.map((c) => <div key={c.version_id} className="row between"><span>{c.code} · {c.name}</span><span className="muted">{c.questions} perguntas · {c.steps} etapa(s)</span></div>)}
            <div className="row between" style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}><b>Total</b><b>{total} perguntas</b></div>
            <small className="muted">Os responsáveis verão apenas estas avaliações. Itens de uso exclusivo da terapeuta (pontuações, quadros de resultado) não aparecem para eles.</small>
          </div>
          <div className="grid3">
            <Field label="Quem vai responder (nome)"><input className="input" value={respondent.name} onChange={(e) => setRespondent({ ...respondent, name: e.target.value })} /></Field>
            <Field label="Relação com a criança"><input className="input" value={respondent.relation} onChange={(e) => setRespondent({ ...respondent, relation: e.target.value })} /></Field>
            <Field label="Validade do link (dias)"><input className="input" type="number" min={1} max={120} value={days} onChange={(e) => setDays(e.target.value)} /></Field>
          </div>
          <Field label="Mensagem para a família (opcional)" hint="Aparece no início da página."><textarea className="textarea" rows={2} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Ex.: Respondam com calma; qualquer dúvida, me chamem." /></Field>
        </div>
      )}
    </Modal>
  );
}

function LinkModal({ p, link, onClose }) {
  const toast = useToast();
  const g = (p.guardians || []).find((x) => x.phone || x.email) || {};
  const first = (p.name || '').split(/\s+/)[0] || 'a criança';
  const text = `Olá! Segue o link para responder ${link.forms?.length > 1 ? 'os questionários' : 'o questionário'} sobre ${first}: ${link.link}\nAs respostas são salvas automaticamente e você pode continuar depois pelo mesmo link. Válido até ${new Date(link.expires_at).toLocaleDateString('pt-BR')}.`;
  const phone = String(g.phone || '').replace(/\D/g, '');
  const wa = `https://wa.me/${phone ? (phone.length <= 11 ? `55${phone}` : phone) : ''}?text=${encodeURIComponent(text)}`;
  const mail = `mailto:${encodeURIComponent(g.email || '')}?subject=${encodeURIComponent(`Questionário sobre ${first}`)}&body=${encodeURIComponent(text)}`;
  const copy = async () => { try { await navigator.clipboard.writeText(link.link); toast('Link copiado.'); } catch { toast('Não foi possível copiar automaticamente — selecione o link e copie.', 'err'); } };
  return (
    <Modal title="Link seguro gerado" onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Concluir</button>}>
      <div className="stack">
        <div className="banner ok"><CheckCircle2 size={18} /><span>Link individual criado para {p.name || p.identifier}. <b>Ele só é exibido agora</b> — se perder, use “Reenviar (novo link)”.</span></div>
        <input className="input" readOnly value={link.link} onFocus={(e) => e.target.select()} style={{ fontFamily: 'monospace', fontSize: 13 }} />
        <div className="row">
          <button className="btn" onClick={copy}><Copy size={16} />Copiar link</button>
          <a className="btn" href={wa} target="_blank" rel="noreferrer noopener"><MessageCircle size={16} />WhatsApp</a>
          <a className="btn" href={mail}><Mail size={16} />E-mail</a>
        </div>
        <small className="muted">O link não contém dados da criança, expira em {new Date(link.expires_at).toLocaleDateString('pt-BR')} e pode ser desativado a qualquer momento.</small>
      </div>
    </Modal>
  );
}
