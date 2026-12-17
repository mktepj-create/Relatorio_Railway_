// Extração de texto anotado e de formatação a partir de modelos em Word (.docx) e PDF.
import JSZip from 'jszip';
import { parseXml, bodyOf, kids, desc, paragraphText, paragraphInfo, styleMap, normTitle } from './docxXml.js';
import { AppError } from '../lib/http.js';

export function detectType(filename, mime) {
  const f = (filename || '').toLowerCase();
  if (f.endsWith('.docx') || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
  if (f.endsWith('.pdf') || mime === 'application/pdf') return 'pdf';
  throw new AppError(400, 'Envie o modelo em PDF ou Word (.docx, .doc), ODT ou RTF.');
}

// ---------------- DOCX ----------------
export async function parseDocx(buffer) {
  let zip;
  try { zip = await JSZip.loadAsync(buffer); } catch { throw new AppError(400, 'Não foi possível abrir o arquivo Word. Verifique se ele não está corrompido ou protegido por senha.'); }
  const docXml = await zip.file('word/document.xml')?.async('string');
  if (!docXml) throw new AppError(400, 'Arquivo Word inválido (document.xml ausente).');
  const styles = styleMap(await zip.file('word/styles.xml')?.async('string'));
  const doc = parseXml(docXml);
  const body = bodyOf(doc);
  const blocks = [];
  const lines = [];
  kids(body).forEach((node, index) => {
    if (node.nodeName === 'w:p') {
      const info = paragraphInfo(node, styles);
      const text = paragraphText(node).trim();
      blocks.push({ index, kind: 'p', text, ...info });
      if (!text && !info.hasDrawing) return;
      const tags = [`P${index}`, info.styleName && `estilo=${info.styleName}`, info.bold && 'negrito', info.size && `tam=${info.size}`,
        info.align && info.align !== 'left' && info.align !== 'both' && `alinh=${info.align}`, info.isList && 'lista', info.hasDrawing && 'imagem'].filter(Boolean);
      lines.push(`[${tags.join('|')}] ${text || '(imagem)'}`);
    } else if (node.nodeName === 'w:tbl') {
      const rows = desc(node, 'w:tr').map((tr) => desc(tr, 'w:tc').map((tc) => desc(tc, 'w:p').map((p) => paragraphText(p).trim()).filter(Boolean).join(' / ')).join(' | '));
      blocks.push({ index, kind: 'tbl', text: rows.join('\n'), hasDrawing: desc(node, 'w:drawing').length > 0 });
      lines.push(`[T${index}|tabela]\n${rows.map((r) => `  ${r}`).join('\n')}`);
    }
  });
  // Cabeçalho e rodapé (apenas para informação; o arquivo original é reaproveitado na exportação).
  const hf = [];
  for (const name of Object.keys(zip.files)) {
    if (/^word\/(header|footer)\d*\.xml$/.test(name)) {
      const x = parseXml(await zip.file(name).async('string'));
      const t = desc(x, 'w:p').map((p) => paragraphText(p).trim()).filter(Boolean).join(' / ');
      const img = desc(x, 'w:drawing').length > 0 || desc(x, 'w:pict').length > 0;
      if (t || img) hf.push({ part: name.includes('header') ? 'cabeçalho' : 'rodapé', text: t, hasImage: img });
    }
  }
  const annotated = [
    ...hf.map((h) => `[${h.part}${h.hasImage ? '|imagem' : ''}] ${h.text}`),
    ...lines,
  ].join('\n');
  const sectPr = desc(body, 'w:sectPr').pop();
  const pgMar = sectPr ? desc(sectPr, 'w:pgMar')[0] : null;
  return {
    annotated, blocks, headerFooter: hf,
    fonts: { default: styles.defaults.font, size: styles.defaults.size },
    margins: pgMar ? { top: Number(pgMar.getAttribute('w:top')), bottom: Number(pgMar.getAttribute('w:bottom')), left: Number(pgMar.getAttribute('w:left')), right: Number(pgMar.getAttribute('w:right')) } : null,
  };
}

// Localiza, no .docx original, os parágrafos que servirão de molde de formatação.
export function captureDocxFormatting(blocks, structure) {
  const paras = blocks.filter((b) => b.kind === 'p');
  const matched = {};
  let searchFrom = 0;
  for (const s of structure.sections || []) {
    const t = normTitle(s.title);
    if (!t) continue;
    const hit = paras.find((p) => p.index >= searchFrom && (normTitle(p.text) === t || (normTitle(p.text).startsWith(t) && normTitle(p.text).length - t.length < 4)));
    if (hit) { matched[s.key] = hit.index; searchFrom = hit.index + 1; }
  }
  const indices = Object.values(matched).sort((a, b) => a - b);
  const firstHeading = indices[0] ?? null;
  const headingByLevel = {};
  for (const s of structure.sections || []) {
    if (matched[s.key] != null && headingByLevel[s.level || 1] == null) headingByLevel[s.level || 1] = matched[s.key];
  }
  const headingSet = new Set(indices);
  const isBody = (p) => !headingSet.has(p.index) && !p.isList && !p.hasDrawing && p.text.length > 60;
  const body = paras.find((p) => firstHeading != null && p.index > firstHeading && isBody(p)) || paras.filter(isBody).sort((a, b) => b.text.length - a.text.length)[0];
  const list = paras.find((p) => p.isList && p.text.length > 3);
  // Linhas curtas do tipo "Rótulo: valor" (ex.: bloco de identificação) têm formatação própria.
  const compact = paras.find((p) => firstHeading != null && p.index > firstHeading && !headingSet.has(p.index) && !p.isList && !p.hasDrawing
    && p.text.length > 3 && p.text.length < 120 && /^[^:]{2,40}:/.test(p.text));
  const titleNorm = normTitle(structure.document_title);
  const title = titleNorm ? paras.find((p) => normTitle(p.text) === titleNorm && (firstHeading == null || p.index <= firstHeading)) : null;
  // Mantém do início do documento apenas blocos com imagem (ex.: logotipo no corpo).
  const preambleKeep = blocks.filter((b) => (firstHeading == null || b.index < firstHeading) && b.hasDrawing).map((b) => b.index);
  // O modelo separa seções com parágrafo vazio antes do título?
  const byIndex = new Map(blocks.map((b) => [b.index, b]));
  const withBlank = indices.slice(1).filter((i) => { const prev = byIndex.get(i - 1); return prev && prev.kind === 'p' && !prev.text && !prev.hasDrawing; }).length;
  // Amostras de formatação POR SEÇÃO (cada seção do modelo pode ter título, corpo, listas e tabelas próprios).
  const order = (structure.sections || []).filter((s) => matched[s.key] != null).map((s) => ({ key: s.key, at: matched[s.key] })).sort((a, b) => a.at - b.at);
  const sectionSamples = {};
  order.forEach((o, i) => {
    const end = order[i + 1]?.at ?? blocks.length;
    const region = blocks.filter((b) => b.index > o.at && b.index < end);
    const rp = region.filter((b) => b.kind === 'p');
    const lv = (b) => b.text.length > 2 && b.text.length < 160 && /^[^:]{2,45}:/.test(b.text);
    sectionSamples[o.key] = {
      heading: o.at,
      body: rp.find((b) => !b.isList && !b.hasDrawing && b.text.length > 60 && !lv(b))?.index ?? null,
      list: rp.find((b) => b.isList && b.text.length > 2)?.index ?? null,
      compact: rp.find((b) => !b.isList && lv(b))?.index ?? null,
      table: region.find((b) => b.kind === 'tbl')?.index ?? null,
    };
  });
  // Fechamento do modelo (local e data, linha de assinatura e linhas do nome/registro), usado como molde.
  const textOrder = order.filter((o) => (structure.sections || []).find((x) => x.key === o.key)?.type !== 'assinatura');
  const lastStart = textOrder.length ? textOrder[textOrder.length - 1].at : -1;
  const tail = paras.filter((p) => p.index > lastStart).slice(-14);
  const lineIdx = tail.find((p) => /_{6,}/.test(p.text))?.index ?? null;
  const dateIdx = tail.find((p) => /\d{1,2}\s+de\s+[a-zç]+\s+de\s+\d{4}|\d{2}\/\d{2}\/\d{4}/i.test(p.text) && p.text.length < 90)?.index ?? null;
  const nameIdx = lineIdx != null ? paras.filter((p) => p.index > lineIdx && p.text && p.text.length < 90).slice(0, 4).map((p) => p.index) : [];
  const closing = lineIdx != null || dateIdx != null ? { lineIndex: lineIdx, dateIndex: dateIdx, nameIndexes: nameIdx } : null;
  // Cabeçalho no corpo do documento (antes do primeiro título): mantém o que é fixo (logotipo, nome da clínica,
  // endereço, linhas em branco) e descarta o que parece dado de exemplo (rótulo: valor, datas).
  const looksData = (t) => /^[^:]{2,45}:\s*\S/.test(t) || /\d{1,2}\/\d{1,2}\/\d{2,4}/.test(t);
  const preambleAll = blocks.filter((b) => (firstHeading == null ? false : b.index < firstHeading) && b.index !== title?.index
    && (b.kind === 'p' ? (b.hasDrawing || !looksData(b.text)) : (b.hasDrawing && !looksData(b.text)))).map((b) => b.index);
  return {
    v: 2, sectionSamples, closing, preambleAll,
    blankBeforeHeading: indices.length > 1 && withBlank >= (indices.length - 1) / 2,
    matched, headingByLevel, bodyIndex: body?.index ?? null, listIndex: list?.index ?? null, compactIndex: compact?.index ?? null,
    titleIndex: title?.index ?? null, firstHeading, preambleKeep,
    unmatched: (structure.sections || []).filter((s) => matched[s.key] == null && s.type !== 'assinatura').map((s) => s.title),
  };
}

// ---------------- PDF ----------------
let pdfjsPromise = null;
const pdfjs = () => (pdfjsPromise ||= import('pdfjs-dist/legacy/build/pdf.mjs'));

export async function parsePdf(buffer) {
  const lib = await pdfjs();
  let pdf;
  try {
    pdf = await lib.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  } catch (e) {
    throw new AppError(400, e?.name === 'PasswordException' ? 'O PDF está protegido por senha. Envie uma versão sem senha.' : 'Não foi possível ler o PDF enviado.');
  }
  const pageLines = [];
  const fontSizes = {};
  const fontNames = {};
  for (let n = 1; n <= Math.min(pdf.numPages, 40); n++) {
    const page = await pdf.getPage(n);
    await page.getOperatorList();
    const tc = await page.getTextContent();
    const viewport = page.getViewport({ scale: 1 });
    const rows = new Map();
    for (const it of tc.items) {
      if (!it.str) continue;
      const y = Math.round(it.transform[5]);
      const size = Math.round(Math.hypot(it.transform[2], it.transform[3]) * 10) / 10;
      let real = '';
      try { real = page.commonObjs.get(it.fontName)?.name || ''; } catch { real = ''; }
      const bold = /bold|black|heavy|semibold/i.test(real);
      const key = [...rows.keys()].find((k) => Math.abs(k - y) <= 2) ?? y;
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push({ x: it.transform[4], str: it.str, size, bold, font: real.replace(/^[A-Z]{6}\+/, '') });
    }
    const lines = [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([y, items]) => {
      items.sort((a, b) => a.x - b.x);
      const text = items.map((i) => i.str).join('').replace(/\s+/g, ' ').trim();
      const size = Math.max(...items.map((i) => i.size));
      const bold = items.filter((i) => i.str.trim()).every((i) => i.bold);
      const minX = Math.min(...items.map((i) => i.x));
      const centered = Math.abs((minX + (viewport.width - minX - 0)) / 2 - viewport.width / 2) < 30 && minX > viewport.width * 0.2;
      for (const i of items) {
        const len = i.str.length;
        fontSizes[i.size] = (fontSizes[i.size] || 0) + len;
        if (i.font) fontNames[i.font] = (fontNames[i.font] || 0) + len;
      }
      return { y, yRel: y / viewport.height, text, size, bold, centered };
    }).filter((l) => l.text);
    pageLines.push(lines);
  }
  if (!pageLines.flat().length) throw new AppError(400, 'O PDF não contém texto selecionável (provavelmente é uma imagem escaneada). Envie a versão em Word ou um PDF gerado a partir do editor de texto.');
  // Cabeçalho/rodapé: linhas repetidas no topo/base de várias páginas.
  const counts = {};
  for (const lines of pageLines) for (const l of lines) if (l.yRel > 0.88 || l.yRel < 0.1) counts[l.text.replace(/\d+/g, '#')] = (counts[l.text.replace(/\d+/g, '#')] || 0) + 1;
  const repeated = new Set(Object.entries(counts).filter(([, c]) => pageLines.length > 1 && c >= Math.ceil(pageLines.length / 2)).map(([t]) => t));
  const header = [], footer = [];
  const out = [];
  pageLines.forEach((lines, pi) => {
    for (const l of lines) {
      const key = l.text.replace(/\d+/g, '#');
      if (repeated.has(key)) {
        if (pi === 0) (l.yRel > 0.5 ? header : footer).push(l.text);
        continue;
      }
      const tags = [`tam=${l.size}`, l.bold && 'negrito', l.centered && 'centralizado'].filter(Boolean);
      out.push(`[${tags.join('|')}] ${l.text}`);
    }
  });
  const bodySize = Number(Object.entries(fontSizes).sort((a, b) => b[1] - a[1])[0]?.[0]) || null;
  const bodyFont = Object.entries(fontNames).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  return {
    annotated: [...header.map((h) => `[cabeçalho] ${h}`), ...footer.map((f) => `[rodapé] ${f}`), ...out].join('\n'),
    headerFooter: [...header.map((t) => ({ part: 'cabeçalho', text: t })), ...footer.map((t) => ({ part: 'rodapé', text: t }))],
    fonts: { default: bodyFont ? simplifyFont(bodyFont) : null, size: bodySize ? Math.round(bodySize) : null },
    pages: pdf.numPages,
  };
}

function simplifyFont(name) {
  const base = name.replace(/[-,](Bold|Italic|Regular|BoldItalic|MT|PSMT|Oblique).*$/i, '').replace(/MT$|PSMT$/, '');
  const known = { ArialMT: 'Arial', Arial: 'Arial', TimesNewRomanPSMT: 'Times New Roman', TimesNewRoman: 'Times New Roman', Calibri: 'Calibri', Cambria: 'Cambria', Verdana: 'Verdana', Georgia: 'Georgia', Helvetica: 'Arial' };
  return known[base] || base.replace(/([a-z])([A-Z])/g, '$1 $2');
}
