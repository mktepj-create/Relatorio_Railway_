// OCR local (Tesseract, português): o conteúdo de imagens e PDFs escaneados é lido no próprio servidor,
// sem enviar a imagem para serviços externos.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../config.js';
import { AppError } from '../lib/http.js';
import { queued, runCmd } from './pdf.js';

const tesseractPath = process.env.TESSERACT_PATH || 'tesseract';

let available = null;
export async function ocrAvailable() {
  if (available !== null) return available;
  try { await runCmd(tesseractPath, ['--version'], 15000); available = true; } catch { available = false; }
  return available;
}

function tesseractTsv(imagePath) {
  return new Promise((resolve, reject) => {
    const p = spawn(tesseractPath, [imagePath, 'stdout', '-l', 'por+eng', '--psm', '3', 'tsv'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('timeout')); }, 120000);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve(out) : reject(new Error(`tesseract exit ${code}`)); });
  });
}

// Reconstrói as linhas a partir do TSV do Tesseract e calcula a confiança média.
function linesFromTsv(tsv) {
  const rows = tsv.split('\n').slice(1).map((l) => l.split('\t')).filter((c) => c.length >= 12);
  const lines = new Map();
  let confSum = 0, confN = 0;
  for (const c of rows) {
    const [level, , block, par, line, word, , top, , , conf, ...rest] = c;
    const text = rest.join('\t');
    if (level !== '5' || !text.trim()) continue;
    const key = `${block}.${par}.${line}`;
    if (!lines.has(key)) lines.set(key, { top: Number(top), words: [] });
    lines.get(key).words.push({ n: Number(word), text });
    const cf = Number(conf);
    if (cf >= 0) { confSum += cf; confN++; }
  }
  const out = [];
  let prevBlock = null;
  for (const [key, l] of lines) {
    const block = key.split('.').slice(0, 2).join('.');
    if (prevBlock && block !== prevBlock) out.push('');
    prevBlock = block;
    out.push(l.words.sort((a, b) => a.n - b.n).map((w) => w.text).join(' '));
  }
  return { lines: out, confidence: confN ? Math.round(confSum / confN) : 0 };
}

// Prepara a imagem para leitura: corrige rotação (EXIF), tons de cinza, contraste e tamanho.
export async function normalizeImage(buffer, { maxSide = 2600 } = {}) {
  try {
    return await sharp(buffer, { failOn: 'none' }).rotate().resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true })
      .grayscale().normalize().png().toBuffer();
  } catch {
    throw new AppError(400, 'Não foi possível abrir a imagem. Envie em JPG, PNG, WEBP ou TIFF (fotos HEIC do iPhone: exporte como JPG).');
  }
}

export async function ocrImages(pngBuffers) {
  if (!(await ocrAvailable())) throw new AppError(503, 'A leitura de imagens (OCR) não está instalada no servidor. Use o Dockerfile atualizado do projeto.');
  const pages = [];
  for (const buf of pngBuffers) {
    pages.push(await queued(async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-ocr-'));
      try {
        const file = path.join(dir, 'p.png');
        await fs.writeFile(file, buf);
        return linesFromTsv(await tesseractTsv(file));
      } finally {
        fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    }));
  }
  return pages;
}

// PDF escaneado → imagens das páginas (200 dpi) → OCR.
export async function pdfPagesAsPng(pdfBuffer, { dpi = 200, maxPages = 30 } = {}) {
  return queued(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-ocrpdf-'));
    try {
      const input = path.join(dir, 'in.pdf');
      await fs.writeFile(input, pdfBuffer);
      await runCmd(config.pdftoppmPath, ['-png', '-gray', '-r', String(dpi), '-l', String(maxPages), input, path.join(dir, 'pg')], 180000);
      const files = (await fs.readdir(dir)).filter((f) => f.startsWith('pg') && f.endsWith('.png'))
        .sort((a, b) => Number(a.match(/(\d+)\.png$/)[1]) - Number(b.match(/(\d+)\.png$/)[1]));
      return await Promise.all(files.map((f) => fs.readFile(path.join(dir, f))));
    } catch (e) {
      if (e.code === 'ENOENT') throw new AppError(503, 'O leitor de PDF (Poppler) não está instalado no servidor.');
      throw new AppError(400, 'Não foi possível ler as páginas do PDF.');
    } finally {
      fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}

// OCR com posição de cada linha (em pixels da imagem) — usado para ligar perguntas aos campos do formulário.
export async function ocrLinesWithBoxes(pngBuffer) {
  if (!(await ocrAvailable())) throw new AppError(503, 'A leitura de imagens (OCR) não está instalada no servidor.');
  return queued(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-ocrb-'));
    try {
      const file = path.join(dir, 'p.png');
      await fs.writeFile(file, pngBuffer);
      const tsv = await tesseractTsv(file);
      const map = new Map();
      for (const c of tsv.split('\n').slice(1).map((l) => l.split('\t')).filter((x) => x.length >= 12)) {
        const [level, , block, par, line, , left, top, width, height, conf, ...rest] = c;
        const text = rest.join('\t');
        if (level !== '5' || !text.trim()) continue;
        const key = `${block}.${par}.${line}`;
        const L = map.get(key) || { words: [], x0: Infinity, y0: Infinity, x1: 0, y1: 0, conf: [] };
        L.words.push(text); L.x0 = Math.min(L.x0, +left); L.y0 = Math.min(L.y0, +top); L.x1 = Math.max(L.x1, +left + +width); L.y1 = Math.max(L.y1, +top + +height);
        if (+conf >= 0) L.conf.push(+conf);
        map.set(key, L);
      }
      return [...map.values()].map((L) => ({ text: L.words.join(' '), x0: L.x0, y0: L.y0, x1: L.x1, y1: L.y1, conf: L.conf.length ? Math.round(L.conf.reduce((a, b) => a + b, 0) / L.conf.length) : 0 }));
    } finally { fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
  });
}
