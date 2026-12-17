// Texto de cada página com posição (coordenadas PDF, origem no canto inferior esquerdo).
// Páginas com camada de texto: lidas diretamente. Páginas digitalizadas: OCR local (marcadas para conferência).
import { pdfPagesAsPng, ocrLinesWithBoxes } from '../ocr.js';

let pdfjsPromise = null;
const pdfjs = () => (pdfjsPromise ||= import('pdfjs-dist/legacy/build/pdf.mjs'));
const DPI = 200;

async function textLayer(buffer) {
  const lib = await pdfjs();
  const pdf = await lib.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const rows = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5], h = Math.abs(it.transform[3]) || it.height || 8, w = it.width || 0;
      let row = rows.find((r) => Math.abs(r.y - y) <= Math.max(2, h * 0.3));
      if (!row) { row = { y, items: [] }; rows.push(row); }
      row.items.push({ x, w, h, str: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    const lines = [];
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      // Separa blocos distantes na mesma altura (colunas) em linhas próprias.
      let cur = null;
      for (const i of r.items) {
        if (!cur || i.x - (cur.x1) > 18) { if (cur) lines.push(cur); cur = { text: i.str, x0: i.x, x1: i.x + i.w, y0: r.y - i.h * 0.25, y1: r.y + i.h }; }
        else { cur.text += (i.x - cur.x1 > 1.5 && !cur.text.endsWith(' ') && !i.str.startsWith(' ') ? ' ' : '') + i.str; cur.x1 = i.x + i.w; cur.y1 = Math.max(cur.y1, r.y + i.h); }
      }
      if (cur) lines.push(cur);
    }
    // Página digitalizada = pouca camada de texto e uma imagem desenhada nela.
    let hasImage = false;
    try {
      const ops = await page.getOperatorList();
      const imgOps = new Set([lib.OPS.paintImageXObject, lib.OPS.paintInlineImageXObject, lib.OPS.paintImageXObjectRepeat].filter(Boolean));
      hasImage = ops.fnArray.some((f) => imgOps.has(f));
    } catch { hasImage = true; }
    pages.push({ hasImage, w: vp.width, h: vp.height, lines: lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text) });
  }
  return pages;
}

export async function pdfPagesText(buffer) {
  const pages = await textLayer(buffer);
  const scanned = pages.map((p, i) => { const n = p.lines.map((l) => l.text).join('').replace(/\s/g, '').length; return (n < 80 && p.hasImage) || n < 3 ? i : -1; }).filter((i) => i >= 0);
  if (scanned.length) {
    const imgs = await pdfPagesAsPng(buffer, { dpi: DPI, maxPages: pages.length });
    for (const i of scanned) {
      if (!imgs[i]) continue;
      const k = 72 / DPI;
      const ocr = await ocrLinesWithBoxes(imgs[i]);
      pages[i].lines = ocr.map((l) => ({ text: l.text, x0: l.x0 * k, x1: l.x1 * k, y0: pages[i].h - l.y1 * k, y1: pages[i].h - l.y0 * k, conf: l.conf })).filter((l) => l.text.trim());
      pages[i].ocr = true;
      pages[i].ocrConfidence = ocr.length ? Math.round(ocr.reduce((a, b) => a + b.conf, 0) / ocr.length) : 0;
    }
  }
  return pages.map((p) => ({ ...p, lines: p.lines.map((l, j) => ({ id: `L${j + 1}`, ...l })) }));
}
