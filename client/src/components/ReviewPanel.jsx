import { useState } from 'react';
import { ShieldCheck, FileDown, FileType2, Eye, CheckCircle2, LockOpen, ScanSearch, Check, X, CornerDownRight } from 'lucide-react';
import { post, get, download, fmtDateTime } from '../api.js';
import { Spinner, useAction, useConfirm, useToast, Empty } from '../ui.jsx';

const CAT = {
  informacao_ausente: 'Informação ausente', contradicao: 'Contradição', gramatica: 'Redação', terminologia: 'Terminologia', repeticao: 'Repetição',
  conclusao_incoerente: 'Conclusão incoerente', afirmacao_sem_sustentacao: 'Afirmação sem sustentação', desvio_do_modelo: 'Desvio do modelo', requer_confirmacao: 'Requer confirmação',
};
const ORIGIN = { ia: 'IA', sistema: 'verificação automática', geracao: 'pendência da geração' };

export default function ReviewPanel({ rep, setRep, locked, goToSection }) {
  const [busy, run] = useAction();
  const [filter, setFilter] = useState('aberto');
  const [pages, setPages] = useState(null);
  const confirm = useConfirm();
  const toast = useToast();
  const review = rep.review;
  const issues = (review?.issues || []).filter((i) => filter === 'todos' || i.state === 'aberto');
  const openCount = (review?.issues || []).filter((i) => i.state === 'aberto').length;
  const secTitle = (k) => rep.content?.sections?.find((s) => s.key === k)?.title;
  const hasContent = rep.content?.sections?.some((s) => s.content?.trim());

  const runReview = () => run('rev', async () => { const r = await post(`/reports/${rep.id}/review`); setRep((x) => ({ ...x, review: r.review, status: r.status })); }, 'Revisão concluída.');
  const act = (id, action) => run(`i-${id}`, async () => {
    const r = await post(`/reports/${rep.id}/review/${id}`, { action });
    setRep((x) => ({ ...x, review: r.review, ...(action === 'apply' ? { content: r.content, content_version: r.content_version } : {}) }));
  }, action === 'apply' ? 'Correção aplicada ao texto.' : undefined);

  const approve = async () => {
    try {
      const r = await post(`/reports/${rep.id}/approve`, {});
      setRep((x) => ({ ...x, ...r })); toast('Relatório aprovado.');
    } catch (e) {
      if (e.status !== 428) return toast(e, 'err');
      const msg = e.data?.needs === 'review'
        ? 'A revisão inteligente ainda não foi executada. Recomenda-se revisar antes de aprovar.\n\nDeseja aprovar mesmo assim, sob sua responsabilidade técnica?'
        : `${e.message}\n\nAo aprovar, você confirma que leu o documento e assume a responsabilidade técnica pelo conteúdo.`;
      if (!(await confirm({ title: 'Aprovar relatório', message: msg, confirmLabel: 'Aprovar' }))) return;
      const r = await post(`/reports/${rep.id}/approve`, { acknowledge: true }).catch((e2) => { toast(e2, 'err'); return null; });
      if (r) { setRep((x) => ({ ...x, ...r })); toast('Relatório aprovado.'); }
    }
  };
  const reopen = async () => {
    if (!(await confirm({ title: 'Reabrir para edição', message: 'O relatório volta para "em andamento". A versão aprovada permanece no histórico de versões.' }))) return;
    run('reopen', async () => { const r = await post(`/reports/${rep.id}/reopen`); setRep((x) => ({ ...x, ...r })); }, 'Relatório reaberto para edição.');
  };
  const preview = () => run('prev', async () => setPages((await get(`/reports/${rep.id}/preview`)).pages));

  if (!hasContent) return <div className="card"><Empty icon={ScanSearch} title="Gere ou escreva o documento antes de revisar" /></div>;
  return (
    <div className="stack" style={{ gap: 18 }}>
      <section className="card">
        <div className="card-head">
          <div><h2>Revisão inteligente</h2>{review && <small>Executada em {fmtDateTime(review.at)} · {openCount} alerta(s) em aberto</small>}</div>
          {!locked && <button className="btn ai" onClick={runReview} disabled={!!busy}>{busy === 'rev' ? <><Spinner />Revisando…</> : <><ScanSearch size={17} />{review ? 'Revisar novamente' : 'Executar revisão'}</>}</button>}
        </div>
        {!review ? <p className="ink2">Verifica informações ausentes, contradições, gramática, terminologia, repetições, coerência da conclusão, afirmações sem sustentação nos dados e aderência ao modelo.</p> : (
          <div className="stack">
            {review.overall && <p className="pre">{review.overall}</p>}
            {review.ai_error && <div className="banner warn">A parte de IA da revisão não pôde ser executada: {review.ai_error} As verificações automáticas foram feitas.</div>}
            <div className="seg">{[['aberto', `Em aberto (${openCount})`], ['todos', `Todos (${review.issues.length})`]].map(([v, l]) => <button key={v} className={`chip ${filter === v ? 'on' : ''}`} onClick={() => setFilter(v)}>{l}</button>)}</div>
            {issues.length ? issues.map((i) => (
              <div key={i.id} className={`issue ${i.severity} ${i.state !== 'aberto' ? 'closed' : ''}`}>
                <div className="row"><span className="badge">{CAT[i.category] || i.category}</span><small className="muted">{ORIGIN[i.origin]}{secTitle(i.section_key) ? ` · ${secTitle(i.section_key)}` : ''}</small><span className="spacer" />{i.state !== 'aberto' && <span className="badge aprovado">{i.state}</span>}</div>
                <b>{i.problem}</b>
                {i.excerpt && <div className="excerpt">{i.excerpt}</div>}
                {i.replacement && <div className="row nowrap" style={{ alignItems: 'flex-start' }}><CornerDownRight size={16} style={{ marginTop: 6, flex: 'none' }} /><div className="diff-new" style={{ flex: 1 }}>{i.replacement}</div></div>}
                {i.suggestion && <small className="ink2">{i.suggestion}</small>}
                {!locked && i.state === 'aberto' && (
                  <div className="row">
                    {i.replacement && i.excerpt && <button className="btn primary sm" onClick={() => act(i.id, 'apply')} disabled={!!busy}><Check size={15} />Aplicar correção</button>}
                    {i.section_key && secTitle(i.section_key) && <button className="btn sm" onClick={() => goToSection(i.section_key)}>Editar na seção</button>}
                    <button className="btn ghost sm" onClick={() => act(i.id, 'resolve')}><CheckCircle2 size={15} />Resolvido</button>
                    <button className="btn ghost sm" onClick={() => act(i.id, 'ignore')}><X size={15} />Ignorar</button>
                  </div>
                )}
                {!locked && i.state !== 'aberto' && i.state !== 'aplicado' && <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => act(i.id, 'reopen')}>Reabrir alerta</button>}
              </div>
            )) : <div className="banner ok"><CheckCircle2 size={18} />Nenhum alerta em aberto.</div>}
          </div>
        )}
      </section>

      <div className="grid2" style={{ alignItems: 'start' }}>
        <section className="card stack">
          <h2>Aprovação</h2>
          {rep.status === 'aprovado' ? (
            <>
              <div className="banner ok"><ShieldCheck size={18} />Aprovado em {fmtDateTime(rep.approved_at)}. Edição bloqueada; a versão aprovada está no histórico.</div>
              <button className="btn" onClick={reopen} disabled={!!busy}><LockOpen size={17} />Reabrir para edição</button>
            </>
          ) : (
            <>
              <p className="ink2">Nenhum documento é finalizado automaticamente. A aprovação registra data, hora e responsável, e cria uma versão permanente.</p>
              <button className="btn primary" onClick={approve}><ShieldCheck size={17} />Aprovar relatório</button>
            </>
          )}
        </section>
        <section className="card stack">
          <h2>Exportar</h2>
          {rep.status !== 'aprovado' && <div className="banner warn">Antes da aprovação, os arquivos saem marcados como RASCUNHO.</div>}
          <div className="row">
            <button className="btn" onClick={preview} disabled={!!busy}>{busy === 'prev' ? <Spinner /> : <Eye size={17} />}Pré-visualizar</button>
            <button className="btn primary" onClick={() => run('pdf', () => download(`/reports/${rep.id}/export/pdf`))} disabled={!!busy}>{busy === 'pdf' ? <Spinner /> : <FileDown size={17} />}PDF</button>
            <button className="btn primary" onClick={() => run('docx', () => download(`/reports/${rep.id}/export/docx`))} disabled={!!busy}>{busy === 'docx' ? <Spinner /> : <FileType2 size={17} />}Word (.docx)</button>
          </div>
          <small className="muted">{rep.template?.source_type === 'docx' ? 'O Word é montado sobre o seu arquivo-modelo: cabeçalho, rodapé, logotipo, fontes e margens originais.' : 'Formatação definida em Configurações › Documento (logotipo, cabeçalho, rodapé e fonte).'}</small>
        </section>
      </div>

      {pages && (
        <section className="card">
          <div className="card-head"><h2>Prévia do documento final</h2><button className="btn ghost sm" onClick={() => setPages(null)}>Fechar prévia</button></div>
          <div className="pages">{pages.map((src, i) => <img key={i} src={src} alt={`Página ${i + 1}`} />)}</div>
        </section>
      )}
    </div>
  );
}
