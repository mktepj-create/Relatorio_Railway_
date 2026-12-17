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
    try { const x = await post(`/forms/requests/${r.id}/resend`); setLink([{ ...x, id: r.id, recipient: r.recipient, forms: r.forms.map((f) => f.name) }]); load(); } catch (e) { toast(e, 'err'); }
  };
  const revoke = async (r) => {
    if (!(await confirm({ title: 'Desativar link', danger: true, message: 'Os responsáveis não conseguirão mais abrir este link. As respostas já enviadas continuam guardadas. Você pode gerar um novo link depois.', confirmLabel: 'Desativar' }))) return;
    try { await post(`/forms/requests/${r.id}/revoke`); toast('Link desativado.'); load(); } catch (e) { toast(e, 'err'); }
  };
  return (
    <div className="stack">
      <section className="card">
        <div className="card-head">
          <h2 className="row"><ClipboardList size={19} />Questionários (família e escola)</h2>
          <button className="btn primary" onClick={() => setSel(true)}><Send size={17} />Selecionar documentos e enviar</button>
        </div>
        {!list ? <Skeleton /> : !list.length ? <Empty icon={ClipboardList} title="Nenhum questionário enviado">Selecione quais avaliações da biblioteca esta família deve responder. Só as selecionadas aparecem para os responsáveis.</Empty> : (
          <div className="stack">
            {list.map((r) => (
              <div key={r.id} className="card flat stack tight" style={{ background: 'var(--panel-2)' }}>
                <div className="row between">
                  <div>
                    <b>{r.recipient === 'escola' ? 'Escola' : 'Família'} · envio de {fmtDateTime(r.created_at)}</b> <span className={`badge ${r.status === 'concluido' ? 'aprovado' : r.status === 'revogado' || r.expired ? 'err' : 'em_revisao'}`}>{r.expired && r.status !== 'revogado' && r.status !== 'concluido' ? 'Link expirado' : REQ_STATUS[r.status]}</span>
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
      {link && <LinksModal p={p} links={link} onClose={() => setLink(null)} />}
    </div>
  );
}

const RCPT = { familia: 'Mãe / responsável', escola: 'Escola' };

function SelectForms({ p, onClose, onCreated }) {
  const [avail, setAvail] = useState(null);
  const [picked, setPicked] = useState({}); // version_id → destinatário
  const [step, setStep] = useState(1);
  const g0 = (p.guardians || [])[0];
  const [who, setWho] = useState({ familia: { name: g0?.name || '', relation: g0?.relation || '' }, escola: { name: '', relation: 'Professor(a)' } });
  const [days, setDays] = useState(30);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  useEffect(() => { get('/forms/available').then(setAvail).catch(() => setAvail([])); }, []);
  const chosen = (avail || []).filter((a) => picked[a.version_id]);
  const groups = ['familia', 'escola'].map((r) => ({ r, forms: chosen.filter((c) => picked[c.version_id] === r) })).filter((x) => x.forms.length);
  const total = chosen.reduce((s, a) => s + a.questions, 0);
  const toggle = (a) => setPicked((x) => { const y = { ...x }; if (y[a.version_id]) delete y[a.version_id]; else y[a.version_id] = a.recipient || 'familia'; return y; });
  const create = async () => {
    setBusy(true);
    const links = [];
    try {
      for (const gr of groups) {
        const r = await post(`/forms/patients/${p.id}/requests`, { versionIds: gr.forms.map((f) => f.version_id), recipient: gr.r, respondent: who[gr.r], days: Number(days) || 30, message });
        links.push({ ...r, recipient: gr.r, forms: gr.forms.map((c) => c.name) });
      }
      onCreated(links);
    } catch (e) { toast(e, 'err'); setBusy(false); if (links.length) onCreated(links); }
  };
  return (
    <Modal size="lg" title={step === 1 ? 'Selecionar documentos para esta criança' : 'Revisão antes de gerar os links'} onClose={onClose} footer={step === 1 ? <>
      <span className="muted" style={{ marginRight: 'auto' }}>{chosen.length} selecionado(s) · {total} perguntas</span>
      <button className="btn ghost" onClick={onClose}>Cancelar</button>
      <button className="btn primary" disabled={!chosen.length} onClick={() => setStep(2)}>Revisar</button>
    </> : <>
      <button className="btn ghost" style={{ marginRight: 'auto' }} onClick={() => setStep(1)}><ChevronLeft size={16} />Alterar seleção</button>
      <button className="btn primary" disabled={busy || !chosen.length} onClick={create}>{busy ? <Spinner label="Gerando…" /> : <><Send size={16} />{groups.length > 1 ? `Gerar ${groups.length} links` : 'Gerar link seguro'}</>}</button>
    </>}>
      {step === 1 ? (
        !avail ? <Skeleton /> : !avail.length ? <Empty icon={ClipboardList} title="Nenhum documento disponível">Instale os documentos oficiais em <Link to="/questionarios#biblioteca">Questionários › Biblioteca</Link>.</Empty> : (
          <div className="stack tight">
            <p className="muted" style={{ margin: 0 }}>Marque o que esta criança precisa e escolha quem responde cada um. Mãe/responsável e escola recebem links separados, cada um só com os seus documentos.</p>
            {avail.map((a) => (
              <div key={a.version_id} className={`fq-sel ${picked[a.version_id] ? 'on' : ''}`}>
                <input type="checkbox" aria-label={a.name} checked={!!picked[a.version_id]} onChange={() => toggle(a)} />
                <div className="grow" onClick={() => toggle(a)} style={{ cursor: 'pointer' }}><b>{a.name}</b>{a.official && <span className="badge aprovado" style={{ marginLeft: 6 }}>Oficial</span>}<div><small className="muted">{a.code} · {a.questions} perguntas{a.description ? ` · ${a.description}` : ''}</small></div></div>
                {picked[a.version_id] && (
                  <div className="seg" role="radiogroup" aria-label="Quem responde">
                    {Object.entries(RCPT).map(([k, l]) => <button key={k} type="button" className={`btn sm ${picked[a.version_id] === k ? 'primary' : 'ghost'}`} aria-pressed={picked[a.version_id] === k} onClick={() => setPicked((x) => ({ ...x, [a.version_id]: k }))}>{l}</button>)}
                  </div>
                )}
              </div>
            ))}
          </div>
        )
      ) : (
        <div className="stack">
          <div className="card flat"><small className="muted">Criança</small><div><b>{p.name || p.identifier}</b>{p.age ? <small className="muted"> · {p.age}</small> : null}</div></div>
          {groups.map((gr) => (
            <div key={gr.r} className="card flat stack tight">
              <b>{gr.r === 'escola' ? 'Link para a escola' : 'Link para a mãe / responsável'} ({gr.forms.length})</b>
              {gr.forms.map((c) => <div key={c.version_id} className="row between"><span>{c.name}</span><span className="muted">{c.questions} perguntas</span></div>)}
              <div className="grid2">
                <Field label={gr.r === 'escola' ? 'Professor(a) (opcional)' : 'Quem vai responder'}><input className="input" value={who[gr.r].name} onChange={(e) => setWho({ ...who, [gr.r]: { ...who[gr.r], name: e.target.value } })} /></Field>
                <Field label={gr.r === 'escola' ? 'Função' : 'Relação com a criança'}><input className="input" value={who[gr.r].relation} onChange={(e) => setWho({ ...who, [gr.r]: { ...who[gr.r], relation: e.target.value } })} /></Field>
              </div>
            </div>
          ))}
          <small className="muted">Itens de uso exclusivo da terapeuta (pontuações, quadros de resultado) não aparecem para quem responde. Dados já cadastrados (nome, data de nascimento, escola) aparecem preenchidos para conferência.</small>
          <div className="grid2">
            <Field label="Validade dos links (dias)"><input className="input" type="number" min={1} max={120} value={days} onChange={(e) => setDays(e.target.value)} /></Field>
          </div>
          <Field label="Mensagem (opcional)" hint="Aparece no início da página."><textarea className="textarea" rows={2} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Ex.: Respondam com calma; qualquer dúvida, me chamem." /></Field>
        </div>
      )}
    </Modal>
  );
}

function LinksModal({ p, links, onClose }) {
  return (
    <Modal title={links.length > 1 ? 'Links seguros gerados' : 'Link seguro gerado'} onClose={onClose} footer={<button className="btn primary" onClick={onClose}>Concluir</button>}>
      <div className="stack">
        <div className="banner ok"><CheckCircle2 size={18} /><span>{links.length > 1 ? 'Um link para cada destinatário' : 'Link individual'} de {p.name || p.identifier}. <b>Os links só são exibidos agora</b> — se perder, use “Reenviar (novo link)”.</span></div>
        {links.map((l) => <LinkBox key={l.id} p={p} link={l} />)}
      </div>
    </Modal>
  );
}

function LinkBox({ p, link }) {
  const toast = useToast();
  const school = link.recipient === 'escola';
  const g = school ? {} : (p.guardians || []).find((x) => x.phone || x.email) || {};
  const first = (p.name || '').split(/\s+/)[0] || 'a criança';
  const text = `Olá! Segue o link para responder ${link.forms?.length > 1 ? 'os questionários' : 'o questionário'} sobre ${school ? `o(a) estudante ${first}` : first}: ${link.link}\nAs respostas são salvas automaticamente e você pode continuar depois pelo mesmo link. Válido até ${new Date(link.expires_at).toLocaleDateString('pt-BR')}.`;
  const phone = String(g.phone || '').replace(/\D/g, '');
  const wa = `https://wa.me/${phone ? (phone.length <= 11 ? `55${phone}` : phone) : ''}?text=${encodeURIComponent(text)}`;
  const mail = `mailto:${encodeURIComponent(g.email || '')}?subject=${encodeURIComponent(`Questionário sobre ${first}`)}&body=${encodeURIComponent(text)}`;
  const copy = async () => { try { await navigator.clipboard.writeText(link.link); toast('Link copiado.'); } catch { toast('Não foi possível copiar automaticamente — selecione o link e copie.', 'err'); } };
  return (
    <div className="card flat stack tight">
      <b>{school ? 'Escola' : 'Mãe / responsável'}: <span className="muted" style={{ fontWeight: 400 }}>{(link.forms || []).join(' · ')}</span></b>
      <input className="input" readOnly value={link.link} onFocus={(e) => e.target.select()} style={{ fontFamily: 'monospace', fontSize: 13 }} />
      <div className="row">
        <button className="btn sm" onClick={copy}><Copy size={15} />Copiar link</button>
        <a className="btn sm" href={wa} target="_blank" rel="noreferrer noopener"><MessageCircle size={15} />WhatsApp</a>
        <a className="btn sm" href={mail}><Mail size={15} />E-mail</a>
      </div>
      <small className="muted">Não contém dados da criança · expira em {new Date(link.expires_at).toLocaleDateString('pt-BR')} · pode ser desativado a qualquer momento.</small>
    </div>
  );
}
