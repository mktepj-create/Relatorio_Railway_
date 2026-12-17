// Montagem do documento Word final.
// A) Com modelo .docx: reaproveita o próprio arquivo da terapeuta (cabeçalhos, rodapés, logotipos, estilos,
//    margens e numeração) e substitui apenas o corpo, clonando a formatação dos títulos e parágrafos originais.
// B) Sem modelo .docx (modelo em PDF ou nenhum): gera um documento limpo com a identidade visual das configurações.
import JSZip from 'jszip';
import * as docx from 'docx';
import { parseXml, serializeXml, bodyOf, kids, kid, desc, W, setParagraphRuns, inlineRuns, paragraphText, normTitle } from './docxXml.js';

// ---------- conteúdo: texto das seções → blocos ----------
export function contentBlocks(text, labelLines = false) {
  const blocks = [];
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  if (labelLines) {
    // Seções de identificação: uma linha por campo, rótulo em negrito.
    for (const l of lines) {
      const t = l.trim();
      if (!t) continue;
      const m = t.match(/^([^:]{1,60}):\s*(.*)$/);
      blocks.push({ type: 'p', compact: true, text: m && !t.startsWith('**') ? `**${m[1]}:** ${m[2]}` : t });
    }
    return blocks;
  }
  let para = [];
  const flush = () => { if (para.length) { blocks.push({ type: 'p', text: para.join(' ').trim() }); para = []; } };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) { flush(); continue; }
    const li = line.match(/^\s*(?:[-•*]|\d+[.)])\s+(.*)$/);
    if (li) { flush(); blocks.push({ type: 'li', text: li[1], ordered: /^\s*\d/.test(line) }); continue; }
    if (/^\*\*[^*]+:\*\*/.test(line.trim())) { flush(); blocks.push({ type: 'p', text: line.trim(), compact: true }); continue; }
    para.push(line.trim());
  }
  flush();
  return blocks;
}

// ---------- utilidades de imagem ----------
export function imageSize(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), type: 'png' };
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const marker = buf[i + 1];
      const len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7), type: 'jpg' };
      i += 2 + len;
    }
  }
  return null;
}

const EMU_PER_CM = 360000;

async function addImageRun(zip, doc, buf, maxWidthCm, maxHeightCm) {
  const size = imageSize(buf);
  if (!size) return null;
  const ratio = Math.min(maxWidthCm / (size.w / 37.8), maxHeightCm / (size.h / 37.8), 1);
  const cx = Math.round((size.w / 37.8) * ratio * EMU_PER_CM);
  const cy = Math.round((size.h / 37.8) * ratio * EMU_PER_CM);
  const name = `media/to_img_${Date.now()}_${Math.floor(Math.random() * 1e6)}.${size.type === 'png' ? 'png' : 'jpeg'}`;
  zip.file(`word/${name}`, buf);
  const relsPath = 'word/_rels/document.xml.rels';
  const rels = parseXml(await zip.file(relsPath).async('string'));
  const root = rels.documentElement;
  const ids = desc(rels, 'Relationship').map((r) => Number(String(r.getAttribute('Id')).replace(/\D/g, '')) || 0);
  const rid = `rId${Math.max(1000, ...ids) + 1}`;
  const rel = rels.createElementNS('http://schemas.openxmlformats.org/package/2006/relationships', 'Relationship');
  rel.setAttribute('Id', rid);
  rel.setAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image');
  rel.setAttribute('Target', name);
  root.appendChild(rel);
  zip.file(relsPath, serializeXml(rels));
  const ctPath = '[Content_Types].xml';
  const ct = parseXml(await zip.file(ctPath).async('string'));
  const ext = size.type === 'png' ? 'png' : 'jpeg';
  if (!desc(ct, 'Default').some((d) => d.getAttribute('Extension') === ext)) {
    const d = ct.createElementNS('http://schemas.openxmlformats.org/package/2006/content-types', 'Default');
    d.setAttribute('Extension', ext);
    d.setAttribute('ContentType', ext === 'png' ? 'image/png' : 'image/jpeg');
    ct.documentElement.insertBefore(d, ct.documentElement.firstChild);
    zip.file(ctPath, serializeXml(ct));
  }
  const xml = `<w:r xmlns:w="${W}"><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${9000 + Math.floor(Math.random() * 900)}" name="Imagem"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="imagem"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  return doc.importNode(parseXml(xml).documentElement, true);
}

function ensurePPr(doc, p) {
  let pPr = kid(p, 'w:pPr');
  if (!pPr) { pPr = doc.createElementNS(W, 'w:pPr'); p.insertBefore(pPr, p.firstChild); }
  return pPr;
}
function setAlign(doc, p, val) {
  const pPr = ensurePPr(doc, p);
  for (const n of [...kids(pPr, 'w:jc'), ...kids(pPr, 'w:ind')]) pPr.removeChild(n);
  const jc = doc.createElementNS(W, 'w:jc');
  jc.setAttribute('w:val', val);
  // A ordem dos elementos em pPr importa para o Word: jc vem antes de rPr/sectPr e depois de ind/spacing.
  const rPr = kid(pPr, 'w:rPr');
  pPr.insertBefore(jc, rPr || null);
}
function stripNumbering(p) {
  const pPr = kid(p, 'w:pPr');
  if (pPr) for (const n of kids(pPr, 'w:numPr')) pPr.removeChild(n);
}
function keepWithNext(doc, p) {
  const pPr = ensurePPr(doc, p);
  if (!kid(pPr, 'w:keepNext')) {
    const k = doc.createElementNS(W, 'w:keepNext');
    const pStyle = kid(pPr, 'w:pStyle');
    pPr.insertBefore(k, pStyle ? pStyle.nextSibling : pPr.firstChild);
  }
}


// "Rótulo: valor" com a formatação do modelo: o rótulo herda o estilo do rótulo e o valor, o do valor
// (ex.: rótulo em negrito e valor normal), em vez de tudo copiar a primeira palavra.
function runStyles(p) {
  const runs = desc(p, 'w:r').filter((r) => desc(r, 'w:t').some((t) => t.textContent.length));
  let labelR = null, valueR = null, seenColon = false;
  for (const r of runs) {
    const t = desc(r, 'w:t').map((x) => x.textContent).join('');
    if (!seenColon) { labelR = labelR || r; if (t.includes(':')) { seenColon = true; const after = t.split(':').slice(1).join(':').trim(); if (after) valueR = r; } }
    else if (t.trim()) { valueR = valueR || r; }
  }
  return { label: labelR ? kid(labelR, 'w:rPr') : null, value: valueR ? kid(valueR, 'w:rPr') : null };
}
function runWith(doc, rPr, text) {
  const r = doc.createElementNS(W, 'w:r');
  if (rPr) r.appendChild(rPr.cloneNode(true));
  const t = doc.createElementNS(W, 'w:t');
  t.setAttribute('xml:space', 'preserve');
  t.appendChild(doc.createTextNode(text));
  r.appendChild(t);
  return r;
}
function setLabelValue(doc, p, label, value, styles) {
  const st = styles || runStyles(p);
  for (const c of kids(p)) if (c.nodeName !== 'w:pPr') p.removeChild(c);
  if (label != null) p.appendChild(runWith(doc, st.label || st.value, `${label}: `));
  p.appendChild(runWith(doc, st.value || st.label, value));
  return p;
}
function labelValuePara(doc, tpl, text) {
  const m = String(text).replace(/\*\*/g, '').match(/^([^:]{1,60}):\s*(.*)$/);
  if (!tpl || !m) return setParagraphRuns(doc, tpl ? tpl.cloneNode(true) : doc.createElementNS(W, 'w:p'), inlineRuns(text));
  const p = tpl.cloneNode(true);
  stripNumbering(p);
  return setLabelValue(doc, p, m[1].trim(), m[2].trim());
}
const nlab = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
// Preenche a tabela de identificação do modelo com os dados do cadastro; células de exemplo sem dado ficam vazias.
function fillIdTable(doc, tbl, content) {
  const values = new Map();
  for (const line of String(content || '').split('\n')) {
    const m = line.match(/^([^:]{1,60}):\s*(.*)$/);
    if (m) values.set(nlab(m[1]), m[2].trim() === '—' ? '' : m[2].trim());
  }
  const find = (label) => {
    const n = nlab(label);
    if (!n) return undefined;
    if (values.has(n)) return values.get(n);
    for (const [k, v] of values) if (k.startsWith(n) || n.startsWith(k)) return v;
    return undefined;
  };
  const setCell = (tc, text) => {
    const ps = kids(tc, 'w:p');
    const first = ps[0] || tc.appendChild(doc.createElementNS(W, 'w:p'));
    ps.slice(1).forEach((p) => tc.removeChild(p));
    const st = runStyles(first);
    setLabelValue(doc, first, null, text, { label: null, value: st.value || st.label });
  };
  for (const tr of desc(tbl, 'w:tr')) {
    const cells = kids(tr, 'w:tc');
    for (let i = 0; i < cells.length; i++) {
      const txt = kids(cells[i], 'w:p').map((p) => paragraphText(p)).join(' ').trim();
      const inline = txt.match(/^([^:]{1,60}):\s*(.*)$/);
      if (inline && inline[2]) {
        // "Nome: Pedro" na mesma célula.
        const v = find(inline[1]);
        const p = kids(cells[i], 'w:p')[0];
        kids(cells[i], 'w:p').slice(1).forEach((x) => cells[i].removeChild(x));
        setLabelValue(doc, p, inline[1].trim(), v ?? '');
        continue;
      }
      const label = txt.replace(/:\s*$/, '');
      if (txt && i + 1 < cells.length && find(label) !== undefined) {
        setCell(cells[i + 1], find(label) || '');
        i++;
      } else if (txt && i + 1 < cells.length && /:\s*$/.test(txt)) {
        setCell(cells[i + 1], ''); // rótulo do modelo sem dado correspondente: não deixa o exemplo
        i++;
      }
    }
  }
  return tbl;
}

// ---------- A) a partir do .docx da terapeuta ----------
export async function buildFromTemplate(templateBuffer, formatting, model) {
  const zip = await JSZip.loadAsync(templateBuffer);
  const doc = parseXml(await zip.file('word/document.xml').async('string'));
  const body = bodyOf(doc);
  const children = kids(body);
  const sectPr = children.find((c) => c.nodeName === 'w:sectPr') || null;
  const sample = (idx) => (idx != null && children[idx] && children[idx].nodeName === 'w:p' ? children[idx] : null);
  const h1 = sample(formatting.headingByLevel?.[1] ?? formatting.headingByLevel?.[2]);
  const h2 = sample(formatting.headingByLevel?.[2]) || h1;
  const bodyS = sample(formatting.bodyIndex);
  const listS = sample(formatting.listIndex);
  const compactS = sample(formatting.compactIndex) || bodyS;
  const titleS = sample(formatting.titleIndex) || h1;
  // Cabeçalho do corpo: tudo o que é fixo no modelo (logotipo, nome da clínica, endereço, espaçamentos).
  const titleN = normTitle(model.title || '');
  const keep = (formatting.preambleAll || formatting.preambleKeep || []).map((i) => children[i]).filter(Boolean)
    .filter((n) => !(n.nodeName === 'w:p' && titleN && normTitle(paragraphText(n)) === titleN)).map((n) => n.cloneNode(true));
  const samples = formatting.sectionSamples || {};
  const closingS = formatting.closing ? {
    date: sample(formatting.closing.dateIndex), line: sample(formatting.closing.lineIndex),
    names: (formatting.closing.nameIndexes || []).map(sample).filter(Boolean),
  } : null;
  const tableAt = (idx) => (idx != null && children[idx] && children[idx].nodeName === 'w:tbl' ? children[idx] : null);

  const para = (tpl, runs, { list = false } = {}) => {
    let p;
    if (tpl) { p = tpl.cloneNode(true); if (!list) stripNumbering(p); }
    else p = doc.createElementNS(W, 'w:p');
    return setParagraphRuns(doc, p, runs);
  };
  const blank = () => para(bodyS, [{ text: '' }]);

  for (const c of children) if (c !== sectPr) body.removeChild(c);
  const add = (n) => body.insertBefore(n, sectPr);

  keep.forEach(add);
  if (model.draft) add(para(bodyS, [{ text: 'RASCUNHO — documento ainda não aprovado pela terapeuta responsável', bold: true, color: 'C00000' }]));
  if (model.title) add(para(titleS, [{ text: model.title }]));

  for (const s of model.sections) {
    const sm = samples[s.templateKey || s.key] || {};
    const hS = sample(sm.heading) || (s.level === 2 ? h2 : h1);
    const bS = sample(sm.body) || bodyS;
    const lS = sample(sm.list) || listS;
    const cS = sample(sm.compact) || compactS;
    if (formatting.blankBeforeHeading) add(blank());
    const hp = para(hS, [{ text: s.title }], { list: !!sample(sm.heading) });
    keepWithNext(doc, hp);
    add(hp);
    // Identificação em tabela no modelo: preenche a própria tabela (mesmas bordas, larguras e fontes).
    const tbl = s.type === 'identificacao' ? tableAt(sm.table) : null;
    if (tbl) { add(fillIdTable(doc, tbl.cloneNode(true), s.content)); continue; }
    for (const b of contentBlocks(s.content, s.type === 'identificacao')) {
      if (b.type === 'li') {
        if (lS) add(para(lS, inlineRuns(b.text), { list: true }));
        else add(para(bS, [{ text: '•\t' }, ...inlineRuns(b.text)]));
      } else if (b.compact) {
        add(labelValuePara(doc, cS, b.text));
      } else {
        add(para(bS, inlineRuns(b.text)));
      }
    }
  }
  model._closing = closingS;
  await appendSignature({ zip, doc, add, para, bodyS, model });
  zip.file('word/document.xml', serializeXml(doc));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function appendSignature({ zip, doc, add, para, bodyS, model }) {
  const sig = model.signature;
  if (!sig) return;
  const cl = model._closing;
  if (cl && (cl.line || cl.date)) {
    // Fechamento no formato do modelo: mesmos alinhamentos, fontes e espaçamentos da terapeuta.
    // O bloco de fechamento fica inteiro na mesma página (keepNext em todos, menos o último).
    const block = [];
    block.push(para(bodyS, [{ text: '' }]));
    if (sig.dateLine) { block.push(para(cl.date || bodyS, [{ text: sig.dateLine }])); block.push(para(bodyS, [{ text: '' }])); }
    if (sig.image) {
      const run = await addImageRun(zip, doc, sig.image, 6, 2.5);
      if (run) { const p = para(cl.line || bodyS, [{ text: '' }]); for (const r of kids(p, 'w:r')) p.removeChild(r); p.appendChild(run); setAlign(doc, p, 'center'); block.push(p); }
    }
    block.push(cl.line ? cl.line.cloneNode(true) : para(bodyS, [{ text: '_______________________________________' }]));
    let lines = sig.lines.filter(Boolean);
    // Mesmo número de linhas do modelo (ex.: "Terapeuta Ocupacional – CREFITO-3 12345" numa linha só).
    if (cl.names.length >= 1 && lines.length > cl.names.length) lines = [...lines.slice(0, cl.names.length - 1), lines.slice(cl.names.length - 1).join(' – ')];
    lines.forEach((l, i) => { const tpl = cl.names[Math.min(i, cl.names.length - 1)] || cl.line || bodyS; block.push(para(tpl, [{ text: l }])); });
    block.forEach((p, i) => { if (i < block.length - 1) keepWithNext(doc, p); add(p); });
    return;
  }
  add(para(bodyS, [{ text: '' }]));
  if (sig.dateLine) { const p = para(bodyS, [{ text: sig.dateLine }]); setAlign(doc, p, 'right'); add(p); add(para(bodyS, [{ text: '' }])); }
  if (sig.image) {
    const run = await addImageRun(zip, doc, sig.image, 6, 2.5);
    if (run) { const p = para(bodyS, [{ text: '' }]); for (const r of kids(p, 'w:r')) p.removeChild(r); p.appendChild(run); setAlign(doc, p, 'center'); add(p); }
  } else {
    add(para(bodyS, [{ text: '' }]));
  }
  const line = para(bodyS, [{ text: '_______________________________________' }]);
  setAlign(doc, line, 'center'); add(line);
  sig.lines.filter(Boolean).forEach((l, i) => { const p = para(bodyS, [{ text: l, bold: i === 0 }]); setAlign(doc, p, 'center'); add(p); });
}

// ---------- B) documento novo com a identidade visual das configurações ----------
export async function buildFromScratch(model, identity) {
  const font = identity.fontFamily || 'Arial';
  const size = Math.round((identity.fontSize || 11) * 2);
  const line = Math.round((identity.lineSpacing || 1.5) * 240);
  const { Paragraph, TextRun, ImageRun, HeadingLevel, AlignmentType, Header, Footer, PageNumber } = docx;
  const runs = (text, extra = {}) => inlineRuns(text).map((r) => new TextRun({ text: r.text, bold: r.bold || extra.bold, color: extra.color, font, size }));
  const children = [];
  if (model.draft) children.push(new Paragraph({ children: [new TextRun({ text: 'RASCUNHO — documento ainda não aprovado pela terapeuta responsável', bold: true, color: 'C00000', font, size })] }));
  if (model.title) children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 240 }, children: [new TextRun({ text: model.title, bold: true, font, size: size + 6 })] }));
  for (const s of model.sections) {
    children.push(new Paragraph({ heading: s.level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_1, keepNext: true, spacing: { before: 280, after: 120 },
      children: [new TextRun({ text: s.title, bold: true, font, size: s.level === 2 ? size : size + 2, color: '000000' })] }));
    for (const b of contentBlocks(s.content, s.type === 'identificacao')) {
      if (b.type === 'li') children.push(new Paragraph({ bullet: { level: 0 }, spacing: { line, after: 60 }, children: runs(b.text) }));
      else children.push(new Paragraph({ alignment: b.compact ? AlignmentType.LEFT : AlignmentType.JUSTIFIED, spacing: { line, after: b.compact ? 40 : 160 }, children: runs(b.text) }));
    }
  }
  const sig = model.signature;
  if (sig) {
    children.push(new Paragraph({ children: [] }));
    if (sig.dateLine) children.push(new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { after: 480 }, children: runs(sig.dateLine) }));
    if (sig.image && imageSize(sig.image)) {
      const s = imageSize(sig.image);
      const w = Math.min(220, s.w), h = Math.round((s.h / s.w) * w);
      children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ data: sig.image, type: s.type, transformation: { width: w, height: Math.min(h, 90) } })] }));
    } else children.push(new Paragraph({ children: [] }));
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: runs('_______________________________________') }));
    sig.lines.filter(Boolean).forEach((l, i) => children.push(new Paragraph({ alignment: AlignmentType.CENTER, children: runs(l, { bold: i === 0 }) })));
  }
  const headerChildren = [];
  if (identity.logo && imageSize(identity.logo)) {
    const s = imageSize(identity.logo);
    const h = Math.min(60, s.h), w = Math.round((s.w / s.h) * h);
    headerChildren.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new ImageRun({ data: identity.logo, type: s.type, transformation: { width: Math.min(w, 300), height: h } })] }));
  }
  if (identity.headerText) for (const l of identity.headerText.split('\n')) headerChildren.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: l, font, size: size - 4, color: '555555' })] }));
  const footerChildren = [];
  if (identity.footerText) for (const l of identity.footerText.split('\n')) footerChildren.push(new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ text: l, font, size: size - 6, color: '666666' })] }));
  footerChildren.push(new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ children: ['Página ', PageNumber.CURRENT, ' de ', PageNumber.TOTAL_PAGES], font, size: size - 6, color: '666666' })] }));
  const document = new docx.Document({
    creator: identity.author || '', title: model.title || 'Relatório',
    styles: { default: { document: { run: { font, size } } } },
    sections: [{
      properties: { page: { margin: { top: 1418, bottom: 1134, left: 1701, right: 1134 } } },
      headers: { default: new Header({ children: headerChildren.length ? headerChildren : [new Paragraph({ children: [] })] }) },
      footers: { default: new Footer({ children: footerChildren }) },
      children,
    }],
  });
  return docx.Packer.toBuffer(document);
}
