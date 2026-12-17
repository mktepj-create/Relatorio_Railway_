// Relatório consolidado a partir dos documentos: a criança é identificada pelos documentos e, se não estiver
// cadastrada, é cadastrada automaticamente.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FileUp, X } from 'lucide-react';
import { get, uploadMany } from '../api.js';
import { REPORT_KINDS, kindLabel } from '@shared/schema.js';
import { Modal, Field, Spinner, useToast } from '../ui.jsx';

const ACCEPT = '.pdf,.docx,.doc,.odt,.rtf,.txt,.png,.jpg,.jpeg,.webp,.tif,.tiff,.heic,.bmp';

export default function ConsolidatedFromFiles({ onClose }) {
  const nav = useNavigate();
  const toast = useToast();
  const [files, setFiles] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [f, setF] = useState({ template_id: '', kind: 'avaliacao_inicial', vision: false });
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef(null);
  useEffect(() => { get('/templates').then((t) => { const ready = t.filter((x) => x.status === 'pronto'); setTemplates(ready); const d = ready.find((x) => x.is_default) || ready[0]; if (d) setF((x) => ({ ...x, template_id: d.id, kind: d.kind })); }).catch(() => {}); }, []);
  const add = (list) => setFiles((cur) => [...cur, ...[...list].filter((n) => !cur.some((c) => c.name === n.name && c.size === n.size))].slice(0, 30));
  const send = async () => {
    setBusy(true);
    try {
      const r = await uploadMany('/reports/consolidated/from-files', files, { template_id: f.template_id, kind: f.kind, allowVision: f.vision ? 'true' : '' });
      toast(r.patient_created ? `${r.patient_name} foi cadastrada(o) com os dados dos documentos.` : r.existing_report ? `${r.added} documento(s) acrescentado(s) ao relatório final de ${r.patient_name}.` : `Documentos associados a ${r.patient_name}.`);
      (r.rejected || []).filter((x) => !x.skipped).forEach((x) => toast(`${x.filename}: ${x.error}`, 'err'));
      nav(`/relatorios/${r.report_id}`);
    } catch (e) { toast(e, 'err'); setBusy(false); }
  };
  return (
    <Modal title="Relatório final da criança" size="lg" onClose={busy ? undefined : onClose} footer={<><button className="btn ghost" onClick={onClose} disabled={busy}>Cancelar</button>
      <button className="btn primary" disabled={!files.length || busy} onClick={send}>{busy ? <Spinner label="Lendo e identificando a criança…" /> : `Enviar ${files.length || ''} documento(s)`}</button></>}>
      <p className="ink2">Envie todos os documentos de <b>uma</b> criança — o resultado é <b>um único relatório final</b>, no layout do seu modelo. Se a criança já tiver um relatório final, os documentos são acrescentados a ele. A plataforma lê nome, nascimento, responsáveis, escola e diagnóstico nos próprios documentos: se a criança já estiver cadastrada, usa o cadastro; se não, <b>cadastra automaticamente</b>. Depois você confere tudo no relatório.</p>
      <div className={`dropzone card ${drag ? 'over' : ''}`} style={{ minHeight: 150 }}
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}>
        <FileUp size={28} className="muted" />
        <button className="btn" onClick={() => input.current?.click()} disabled={busy}>Escolher arquivos</button>
        <input ref={input} type="file" multiple accept={ACCEPT} hidden onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
        <small className="muted">PDF, Word, fotos ou digitalizações · até 30 arquivos</small>
      </div>
      {files.length > 0 && <div className="chips">{files.map((x) => <span key={x.name + x.size} className="chip on" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>{x.name}{!busy && <button className="icon-btn sm" style={{ minHeight: 20, width: 20 }} onClick={() => setFiles(files.filter((y) => y !== x))} aria-label={`Remover ${x.name}`}><X size={13} /></button>}</span>)}</div>}
      <div className="grid2">
        <Field label="Modelo de relatório">
          <select className="input" value={f.template_id} onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); setF({ ...f, template_id: e.target.value, kind: t?.kind || f.kind }); }}>
            <option value="">Estrutura padrão do sistema</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({kindLabel(t.kind)})</option>)}
          </select>
        </Field>
        <Field label="Tipo de documento"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{REPORT_KINDS.map((k) => <option key={k.v} value={k.v}>{k.l}</option>)}</select></Field>
      </div>
      <label className="check"><input type="checkbox" checked={f.vision} onChange={(e) => setF({ ...f, vision: e.target.checked })} /><span>Leitura avançada pela IA para fotos ruins <small className="muted">(envia a imagem original, com nomes, ao serviço de IA quando a leitura local sai fraca)</small></span></label>
    </Modal>
  );
}
