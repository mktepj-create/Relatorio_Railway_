// Conversão DOCX → PDF (LibreOffice) e PDF → imagens de página (Poppler) para a prévia fiel.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { AppError } from '../lib/http.js';

// Fila simples: no máximo 2 conversões simultâneas para não sobrecarregar o servidor.
let running = 0;
const waiting = [];
async function slot(fn) {
  if (running >= 2) await new Promise((r) => waiting.push(r));
  running++;
  try { return await fn(); } finally { running--; waiting.shift()?.(); }
}

function run(cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('timeout')); }, timeoutMs);
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(`exit ${code}: ${err.slice(0, 300)}`)); });
  });
}

export async function pdfEngineAvailable() {
  try { await run(config.sofficePath, ['--version'], 20000); return true; } catch { return false; }
}

export function docxToPdf(docxBuffer) {
  return slot(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-pdf-'));
    const profile = path.join(os.tmpdir(), `lo-profile-${crypto.randomUUID()}`);
    try {
      const input = path.join(dir, 'documento.docx');
      await fs.writeFile(input, docxBuffer);
      await run(config.sofficePath, ['--headless', '--norestore', '--nolockcheck', `-env:UserInstallation=file://${profile}`,
        '--convert-to', 'pdf:writer_pdf_Export', '--outdir', dir, input], 120000);
      return await fs.readFile(path.join(dir, 'documento.pdf'));
    } catch (e) {
      if (e.code === 'ENOENT') throw new AppError(503, 'O conversor de PDF (LibreOffice) não está instalado no servidor. Use o Dockerfile do projeto ou exporte em Word.');
      throw new AppError(500, 'Não foi possível converter o documento para PDF. Tente novamente; se persistir, exporte em Word.');
    } finally {
      fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      fs.rm(profile, { recursive: true, force: true }).catch(() => {});
    }
  });
}

// Conversão genérica pelo LibreOffice (ex.: .doc/.odt/.rtf → .docx).
export function officeConvert(buffer, inExt, outFmt = 'docx') {
  return slot(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-conv-'));
    const profile = path.join(os.tmpdir(), `lo-profile-${crypto.randomUUID()}`);
    try {
      const input = path.join(dir, `entrada.${inExt.replace(/[^a-z0-9]/gi, '')}`);
      await fs.writeFile(input, buffer);
      await run(config.sofficePath, ['--headless', '--norestore', '--nolockcheck', `-env:UserInstallation=file://${profile}`,
        '--convert-to', outFmt, '--outdir', dir, input], 120000);
      return await fs.readFile(path.join(dir, `entrada.${outFmt.split(':')[0]}`));
    } catch (e) {
      if (e.code === 'ENOENT' && /soffice/.test(String(e.path || e.message))) throw new AppError(503, 'O conversor de documentos (LibreOffice) não está instalado no servidor.');
      throw new AppError(400, 'Não foi possível converter este arquivo. Salve-o como .docx ou PDF e envie novamente.');
    } finally {
      fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      fs.rm(profile, { recursive: true, force: true }).catch(() => {});
    }
  });
}

// Executa um comando externo dentro da fila (usado pelo OCR).
export const queued = (fn) => slot(fn);
export const runCmd = run;

export function pdfToPngs(pdfBuffer, { dpi = 90, maxPages = 30 } = {}) {
  return slot(async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-prev-'));
    try {
      const input = path.join(dir, 'in.pdf');
      await fs.writeFile(input, pdfBuffer);
      await run(config.pdftoppmPath, ['-png', '-r', String(dpi), '-l', String(maxPages), input, path.join(dir, 'pg')], 60000);
      const files = (await fs.readdir(dir)).filter((f) => f.startsWith('pg') && f.endsWith('.png'))
        .sort((a, b) => Number(a.match(/(\d+)\.png$/)[1]) - Number(b.match(/(\d+)\.png$/)[1]));
      return await Promise.all(files.map(async (f) => `data:image/png;base64,${(await fs.readFile(path.join(dir, f))).toString('base64')}`));
    } catch (e) {
      if (e.code === 'ENOENT') throw new AppError(503, 'O gerador de prévia (Poppler) não está instalado no servidor.');
      throw new AppError(500, 'Não foi possível gerar a prévia das páginas.');
    } finally {
      fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });
}
