// Extração do texto de avaliações já realizadas, preservando a ordem e o conteúdo original.
// Tudo acontece no servidor: Word e PDF com texto são lidos diretamente; imagens e PDFs escaneados
// passam por OCR local. Nada aqui chama a IA.
import JSZip from 'jszip';
import crypto from 'node:crypto';
import { parseXml, bodyOf, kids, desc, paragraphText } from './docxXml.js';
import { AppError } from '../lib/http.js';
import { officeConvert } from './pdf.js';
import { ocrImages, normalizeImage, pdfPagesAsPng } from './ocr.js';

const IMG = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic', heif: 'image/heif', gif: 'image/gif', bmp: 'image/bmp' };
export const IMPORT_ACCEPT = '.pdf,.docx,.doc,.odt,.rtf,.txt,.png,.jpg,.jpeg,.webp,.tif,.tiff,.heic,.bmp';

export function detectImportType(filename, mime = '') {
  const ext = (filename || '').toLowerCase().split('.').pop();
  if (ext === 'docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return { type: 'docx', ext: 'docx' };
  if (ext === 'pdf' || mime === 'application/pdf') return { type: 'pdf', ext: 'pdf' };
  if (['doc', 'odt', 'rtf'].includes(ext)) return { type: 'office', ext };
  if (ext === 'txt' || mime === 'text/plain') return { type: 'text', ext: 'txt' };
  if (IMG[ext] || mime.startsWith('image/')) return { type: 'image', ext: IMG[ext] ? ext : mime.split('/')[1] };
  throw new AppError(400, `Formato não suportado (${ext || mime || 'desconhecido'}). Envie PDF, Word (.docx/.doc), ODT, RTF, TXT ou imagem (JPG, PNG, WEBP, TIFF).`);
}

export const mimeFor = (t) => ({ docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pdf: 'application/pdf', txt: 'text/plain', doc: 'application/msword', odt: 'application/vnd.oasis.opendocument.text', rtf: 'application/rtf' }[t.ext] || IMG[t.ext] || 'application/octet-stream');

// ---------- Word ----------
async function docxLines(buffer) {
  let zip;
  try { zip = await JSZip.loadAsync(buffer); } catch { throw new AppError(400, 'Não foi possível abrir o arquivo Word (corrompido ou protegido por senha).'); }
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new AppError(400, 'Arquivo Word inválido.');
  const lines = [];
  const header = [];
  for (const name of Object.keys(zip.files).filter((n) => /^word\/header\d*\.xml$/.test(n)).sort()) {
    const x = parseXml(await zip.file(name).async('string'));
    for (const p of desc(x, 'w:p')) { const t = paragraphText(p).trim(); if (t && !header.includes(t)) header.push(t); }
  }
  lines.push(...header);
  const walk = (node) => {
    for (const n of kids(node)) {
      if (n.nodeName === 'w:p') lines.push(...paragraphText(n).replace(/\t+/g, ' ').split('\n').map((s) => s.trimEnd()));
      else if (n.nodeName === 'w:tbl') {
        for (const tr of desc(n, 'w:tr')) {
          const cells = desc(tr, 'w:tc').map((tc) => desc(tc, 'w:p').map((p) => paragraphText(p).trim()).filter(Boolean).join(' '));
          const uniq = cells.filter((c, i) => c && cells.indexOf(c) === i); // células mescladas repetem o texto
          if (uniq.length) lines.push(uniq.join(' | '));
        }
      } else if (n.nodeName === 'w:sdt') walk(desc(n, 'w:sdtContent')[0] || n);
    }
  };
  walk(bodyOf(parseXml(xml)));
  return lines;
}

// ---------- PDF com texto ----------
let pdfjsPromise = null;
const pdfjs = () => (pdfjsPromise ||= import('pdfjs-dist/legacy/build/pdf.mjs'));

async function pdfTextPages(buffer) {
  const lib = await pdfjs();
  let pdf;
  try {
    pdf = await lib.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0 }).promise;
  } catch (e) {
    throw new AppError(400, e?.name === 'PasswordException' ? 'O PDF está protegido por senha. Envie uma versão sem senha.' : 'Não foi possível ler o PDF enviado.');
  }
  const pages = [];
  for (let n = 1; n <= Math.min(pdf.numPages, 60); n++) {
    const page = await pdf.getPage(n);
    const tc = await page.getTextContent();
    const rows = [];
    for (const it of tc.items) {
      if (!it.str) continue;
      const y = it.transform[5];
      let row = rows.find((r) => Math.abs(r.y - y) <= 2.5);
      if (!row) { row = { y, items: [] }; rows.push(row); }
      row.items.push({ x: it.transform[4], w: it.width || 0, str: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    const gaps = rows.slice(1).map((r, i) => rows[i].y - r.y).filter((g) => g > 0).sort((a, b) => a - b);
    const typical = gaps.length ? gaps[Math.floor(gaps.length * 0.25)] : 14;
    const lines = [];
    let prevY = null;
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      let text = '';
      let end = null;
      for (const i of r.items) {
        if (end != null && i.x - end > 3 && !text.endsWith(' ') && !i.str.startsWith(' ')) text += i.x - end > 40 ? ' | ' : ' ';
        text += i.str;
        end = i.x + i.w;
      }
      text = text.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (prevY != null && prevY - r.y > typical * 1.45) lines.push(''); // espaço vertical grande = novo parágrafo
      lines.push(text);
      prevY = r.y;
    }
    pages.push(lines);
  }
  return { pages, total: pdf.numPages };
}

// Remove cabeçalhos/rodapés repetidos em todas as páginas (mantém a primeira ocorrência).
function dropRepeated(pages) {
  if (pages.length < 2) return pages.flat();
  const key = (t) => t.replace(/\d+/g, '#').toLowerCase();
  const counts = {};
  for (const p of pages) {
    const edge = [...p.slice(0, 3), ...p.slice(-3)];
    for (const t of new Set(edge.map(key))) counts[t] = (counts[t] || 0) + 1;
  }
  const rep = new Set(Object.entries(counts).filter(([, c]) => c >= Math.max(2, Math.ceil(pages.length * 0.6))).map(([t]) => t));
  // Cabeçalhos/rodapés repetidos saem do corpo e ficam uma única vez no início (como cabeçalho do documento).
  const head = [];
  const out = [];
  pages.forEach((p, pi) => {
    p.forEach((t, li) => {
      const k = key(t);
      const atEdge = li < 3 || li >= p.length - 3;
      if (atEdge && rep.has(k)) {
        if (!/^p[áa]gina\s*#|^#\s*(de|\/)\s*#$|^#$/.test(k) && !head.some((h) => key(h) === k)) head.push(t);
        return;
      }
      out.push(t);
    });
    if (pi < pages.length - 1) out.push('');
  });
  if (head.length) out.unshift(...head, '');
  return out;
}

// Junta linhas quebradas pela largura da página (PDF/OCR) sem alterar nenhuma palavra.
export function reflow(lines) {
  const out = [];
  for (const raw of lines) {
    const t = raw.trimEnd();
    const prev = out[out.length - 1];
    if (prev && t && /^[a-zà-ú(,;]/.test(t.trim()) && !/[.:;!?]$/.test(prev) && !/\|/.test(prev) && prev.length > 35) {
      out[out.length - 1] = prev.endsWith('-') && /^[a-zà-ú]/.test(t.trim()) ? prev.slice(0, -1) + t.trim() : `${prev} ${t.trim()}`;
    } else out.push(t);
  }
  // Remove linhas vazias repetidas e nas pontas.
  return out.filter((l, i) => l || (i > 0 && out[i - 1])).join('\n').trim().split('\n');
}

const MIN_CHARS_PER_PAGE = 120;

export async function extractDocument(buffer, filename, mime) {
  const t = detectImportType(filename, mime);
  let lines = [];
  let method = 'texto';
  let pages = 1;
  let ocrConfidence = null;
  let workBuffer = buffer;
  let pdfForPreview = null;
  let docxForPreview = null;

  if (t.type === 'office') {
    workBuffer = await officeConvert(buffer, t.ext, 'docx');
    lines = await docxLines(workBuffer);
    docxForPreview = workBuffer;
    method = 'texto';
  } else if (t.type === 'docx') {
    lines = await docxLines(buffer);
    docxForPreview = buffer;
  } else if (t.type === 'text') {
    lines = buffer.toString('utf8').replace(/\r/g, '').split('\n');
  } else if (t.type === 'pdf') {
    pdfForPreview = buffer;
    const { pages: pg, total } = await pdfTextPages(buffer);
    pages = total;
    const chars = pg.flat().join('').replace(/\s/g, '').length;
    if (chars >= MIN_CHARS_PER_PAGE * Math.min(pg.length, 3) * 0.5) {
      lines = reflow(dropRepeated(pg));
    } else {
      // PDF escaneado (imagem): OCR local página a página.
      const imgs = await pdfPagesAsPng(buffer, { maxPages: 30 });
      const res = await ocrImages(imgs);
      ocrConfidence = Math.round(res.reduce((s, r) => s + r.confidence, 0) / (res.length || 1));
      lines = reflow(dropRepeated(res.map((r) => r.lines)));
      method = 'ocr';
    }
  } else if (t.type === 'image') {
    const png = await normalizeImage(buffer);
    const [res] = await ocrImages([png]);
    ocrConfidence = res.confidence;
    lines = reflow(res.lines);
    method = 'ocr';
  }

  lines = lines.map((l) => l.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').trimEnd());
  // Sem linhas vazias duplicadas.
  lines = lines.filter((l, i) => l.trim() || (i > 0 && lines[i - 1].trim()));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const text = lines.join('\n');
  const chars = text.replace(/\s/g, '').length;
  return { type: t.type, ext: t.ext, lines, text, chars, method, pages, ocrConfidence, pdfForPreview, docxForPreview };
}

// ---------- duplicidade ----------
export const normalizeForCompare = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

export function textFingerprint(text) {
  const n = normalizeForCompare(text);
  return n.length < 40 ? null : crypto.createHash('sha256').update(n).digest('hex');
}

// Conjunto de "trechos" de 5 palavras para medir semelhança entre documentos (independe de formatação).
export function shingles(text, k = 5) {
  const w = normalizeForCompare(text).split(' ').filter((x) => x.length > 1);
  const set = new Set();
  for (let i = 0; i + k <= w.length; i++) set.add(w.slice(i, i + k).join(' '));
  return set;
}

export function similarity(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  for (const x of small) if (big.has(x)) inter++;
  return inter / small.size; // proporção do menor contida no maior
}
