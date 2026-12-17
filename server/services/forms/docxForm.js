// Formulários Word com controles de conteúdo (caixas de seleção, texto, data, lista).
// O documento é preservado: só o conteúdo dos controles muda.
import JSZip from 'jszip';
import { parseXml, serializeXml, desc, kids, kid, W, paragraphText } from '../docxXml.js';
import { AppError } from '../../lib/http.js';

const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const attr = (el, name) => el?.getAttribute(name) ?? el?.getAttributeNS?.(W, name.split(':')[1]) ?? null;
const childByName = (el, name) => (el ? Array.from(el.childNodes || []).find((n) => n.nodeName === name) : null);

async function openDoc(buffer) {
  let zip;
  try { zip = await JSZip.loadAsync(buffer); } catch { throw new AppError(400, 'Não foi possível abrir o arquivo Word.'); }
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new AppError(400, 'Arquivo Word inválido.');
  return { zip, doc: parseXml(xml) };
}

function controlInfo(sdt, index) {
  const pr = childByName(sdt, 'w:sdtPr');
  const content = childByName(sdt, 'w:sdtContent');
  const alias = attr(childByName(pr, 'w:alias'), 'w:val') || '';
  const tag = attr(childByName(pr, 'w:tag'), 'w:val') || '';
  const id = attr(childByName(pr, 'w:id'), 'w:val') || `idx${index}`;
  const cb = childByName(pr, 'w14:checkbox');
  const dd = childByName(pr, 'w:dropDownList') || childByName(pr, 'w:comboBox');
  const isDate = !!childByName(pr, 'w:date');
  const placeholder = !!childByName(pr, 'w:showingPlcHdr');
  const text = desc(content, 'w:t').map((t) => t.textContent).join('');
  let type = 'text';
  let value = placeholder ? '' : text;
  if (cb) { type = 'checkbox'; value = attr(childByName(cb, 'w14:checked'), 'w14:val') === '1' || attr(childByName(cb, 'w14:checked'), 'w14:val') === 'true'; }
  else if (dd) { type = 'dropdown'; }
  else if (isDate) type = 'date';
  return { key: `${id}`, id, alias, tag, type, value, placeholder: placeholder ? text : '', options: dd ? desc(dd, 'w:listItem').map((li) => attr(li, 'w:displayText') || attr(li, 'w:value')) : undefined, index };
}

// Lista de controles e o texto do documento em ordem de leitura, com marcadores ⟦c:chave⟧ no lugar de cada controle.
export async function inspectDocxForm(buffer) {
  const { zip, doc } = await openDoc(buffer);
  const sdts = desc(doc, 'w:sdt').filter((s) => !desc(s, 'w:sdt').length || childByName(childByName(s, 'w:sdtPr'), 'w14:checkbox'));
  const controls = sdts.map((s, i) => controlInfo(s, i));
  const keyOf = new Map(sdts.map((s, i) => [s, controls[i].key]));
  // Texto com marcadores: percorre parágrafos e tabelas na ordem do corpo.
  const body = desc(doc, 'w:body')[0];
  const lines = [];
  const textWithMarkers = (node) => {
    let out = '';
    const walk = (n) => {
      if (n.nodeName === 'w:sdt' && keyOf.has(n)) { out += ` ⟦c:${keyOf.get(n)}⟧ `; return; }
      if (n.nodeName === 'w:t') { out += n.textContent; return; }
      if (n.nodeName === 'w:tab') { out += ' '; return; }
      if (n.nodeName === 'w:br') { out += ' '; return; }
      for (const c of Array.from(n.childNodes || [])) walk(c);
    };
    walk(node);
    return out.replace(/\s+/g, ' ').trim();
  };
  const walkBody = (node) => {
    for (const n of kids(node)) {
      if (n.nodeName === 'w:p') { const t = textWithMarkers(n); if (t) lines.push(t); }
      else if (n.nodeName === 'w:tbl') {
        for (const tr of desc(n, 'w:tr')) {
          const cells = kids(tr, 'w:tc').map((tc) => textWithMarkers(tc));
          if (cells.some(Boolean)) lines.push(cells.join(' | '));
        }
      } else if (n.nodeName === 'w:sdt') {
        const c = childByName(n, 'w:sdtContent');
        if (keyOf.has(n) && !desc(n, 'w:p').length) { lines.push(textWithMarkers(n)); } else if (c) walkBody(c);
      }
    }
  };
  walkBody(body);
  const headers = [];
  for (const name of Object.keys(zip.files).filter((n) => /^word\/(header|footer)\d*\.xml$/.test(n)).sort()) {
    const x = parseXml(await zip.file(name).async('string'));
    for (const p of desc(x, 'w:p')) { const t = paragraphText(p).trim(); if (t) headers.push(t); }
  }
  return { controls, lines, headers, filledCount: controls.filter((c) => (c.type === 'checkbox' ? c.value : !!c.value)).length };
}

function setCheckbox(doc, sdt, checked) {
  const pr = childByName(sdt, 'w:sdtPr');
  const cb = childByName(pr, 'w14:checkbox');
  let ch = childByName(cb, 'w14:checked');
  if (!ch) { ch = doc.createElementNS(W14, 'w14:checked'); cb.insertBefore(ch, cb.firstChild); }
  ch.setAttributeNS(W14, 'w14:val', checked ? '1' : '0');
  const state = childByName(cb, checked ? 'w14:checkedState' : 'w14:uncheckedState');
  const code = attr(state, 'w14:val') || (checked ? '2612' : '2610');
  const ts = desc(childByName(sdt, 'w:sdtContent'), 'w:t');
  if (ts[0]) { ts[0].textContent = String.fromCharCode(parseInt(code, 16)); ts.slice(1).forEach((t) => { t.textContent = ''; }); }
}

function setText(doc, sdt, text) {
  const pr = childByName(sdt, 'w:sdtPr');
  const ph = childByName(pr, 'w:showingPlcHdr');
  if (ph) pr.removeChild(ph);
  const content = childByName(sdt, 'w:sdtContent');
  const runs = desc(content, 'w:r');
  const first = runs[0];
  if (!first) {
    const p = desc(content, 'w:p')[0] || content;
    const r = doc.createElementNS(W, 'w:r');
    const t = doc.createElementNS(W, 'w:t');
    t.setAttribute('xml:space', 'preserve');
    t.textContent = text;
    r.appendChild(t); p.appendChild(r);
    return;
  }
  const rPr = childByName(first, 'w:rPr');
  if (rPr) { const st = childByName(rPr, 'w:rStyle'); if (st && /placeholder/i.test(attr(st, 'w:val') || '')) rPr.removeChild(st); }
  runs.slice(1).forEach((r) => r.parentNode.removeChild(r));
  for (const c of Array.from(first.childNodes)) if (c.nodeName !== 'w:rPr') first.removeChild(c);
  const parts = String(text).split('\n');
  parts.forEach((part, i) => {
    if (i) first.appendChild(doc.createElementNS(W, 'w:br'));
    const t = doc.createElementNS(W, 'w:t');
    t.setAttribute('xml:space', 'preserve');
    t.textContent = part;
    first.appendChild(t);
  });
}

async function mutate(buffer, fn) {
  const { zip, doc } = await openDoc(buffer);
  const sdts = desc(doc, 'w:sdt').filter((s) => !desc(s, 'w:sdt').length || childByName(childByName(s, 'w:sdtPr'), 'w14:checkbox'));
  const result = fn(doc, sdts.map((s, i) => ({ sdt: s, info: controlInfo(s, i) })));
  zip.file('word/document.xml', serializeXml(doc));
  return { buffer: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), result };
}

export async function blankDocxForm(buffer) {
  const { buffer: out } = await mutate(buffer, (doc, list) => {
    for (const { sdt, info } of list) {
      if (info.type === 'checkbox') { if (info.value) setCheckbox(doc, sdt, false); }
      else if (info.value) setText(doc, sdt, '');
    }
  });
  return out;
}

// values = { [chaveDoControle]: string | boolean }
export async function fillDocxForm(buffer, values) {
  const problems = [];
  const { buffer: out } = await mutate(buffer, (doc, list) => {
    const byKey = new Map(list.map((x) => [x.info.key, x]));
    for (const [key, v] of Object.entries(values)) {
      const c = byKey.get(key);
      if (!c) { problems.push({ field: key, problem: 'controle não existe no documento' }); continue; }
      if (c.info.type === 'checkbox') setCheckbox(doc, c.sdt, v === true || v === 'true');
      else setText(doc, c.sdt, String(v ?? ''));
    }
  });
  return { buffer: out, problems };
}

export async function readDocxForm(buffer) {
  const info = await inspectDocxForm(buffer);
  return { values: Object.fromEntries(info.controls.map((c) => [c.key, c.value])), lines: info.lines };
}

// Texto do documento sem o conteúdo dos controles (para provar que nada além das respostas mudou).
export async function docxStaticText(buffer) {
  const info = await inspectDocxForm(buffer);
  return info.lines.map((l) => l.replace(/⟦c:[^⟧]+⟧/g, '⟦⟧')).join('\n');
}
