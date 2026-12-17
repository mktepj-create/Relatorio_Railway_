// Fontes do modelo: detecta as fontes usadas no .docx da terapeuta, verifica se o servidor as tem
// (o PDF é gerado no servidor) e instala as fontes enviadas pela terapeuta para o PDF sair idêntico.
import JSZip from 'jszip';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseXml, desc } from './docxXml.js';
import { getSettings } from './settings.js';
import { getFile } from './repo.js';
import { log } from '../lib/http.js';

const IGNORE = /^(symbol|wingdings|webdings|ms mincho|ms gothic|simsun|mangal|times new roman \(.*\))$/i;
// Fontes com as mesmas medidas já instaladas no servidor (o texto ocupa exatamente o mesmo espaço).
export const METRIC = { calibri: 'Carlito', cambria: 'Caladea', arial: 'Liberation Sans', helvetica: 'Liberation Sans', 'times new roman': 'Liberation Serif', times: 'Liberation Serif', 'courier new': 'Liberation Mono', 'arial narrow': 'Liberation Sans Narrow' };

function run(cmd, args, timeout = 30000) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    const t = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.on('error', () => { clearTimeout(t); resolve(null); });
    p.on('close', () => { clearTimeout(t); resolve(out); });
  });
}

let families = null;
async function installedFamilies() {
  if (families) return families;
  const out = await run('fc-list', [':', 'family']);
  families = new Set((out || '').split('\n').flatMap((l) => l.split(',')).map((f) => f.trim().toLowerCase()).filter(Boolean));
  return families;
}

export async function templateFonts(docxBuffer) {
  const zip = await JSZip.loadAsync(docxBuffer);
  const theme = await zip.file('word/theme/theme1.xml')?.async('string');
  const themeFonts = {};
  if (theme) {
    const t = parseXml(theme);
    const major = desc(desc(t, 'a:majorFont')[0], 'a:latin')[0]?.getAttribute('typeface');
    const minor = desc(desc(t, 'a:minorFont')[0], 'a:latin')[0]?.getAttribute('typeface');
    Object.assign(themeFonts, { majorHAnsi: major, majorAscii: major, minorHAnsi: minor, minorAscii: minor });
  }
  const names = new Set();
  for (const f of Object.keys(zip.files).filter((n) => /^word\/(document|styles|header\d*|footer\d*)\.xml$/.test(n))) {
    const x = parseXml(await zip.file(f).async('string'));
    for (const r of desc(x, 'w:rFonts')) {
      for (const a of ['w:ascii', 'w:hAnsi']) { const v = r.getAttribute(a); if (v) names.add(v); }
      for (const a of ['w:asciiTheme', 'w:hAnsiTheme']) { const v = r.getAttribute(a); if (v && themeFonts[v]) names.add(themeFonts[v]); }
    }
  }
  if (!names.size && themeFonts.minorHAnsi) names.add(themeFonts.minorHAnsi);
  return [...names].filter((n) => n && !IGNORE.test(n));
}

export async function fontStatus(names) {
  const fam = await installedFamilies();
  return names.map((name) => {
    const n = name.toLowerCase();
    if (fam.has(n)) return { name, status: 'instalada' };
    if (METRIC[n] && fam.has(METRIC[n].toLowerCase())) return { name, status: 'compativel', substitute: METRIC[n] };
    return { name, status: 'ausente' };
  });
}

export function isFontFile(buf) {
  const sig = buf.subarray(0, 4).toString('latin1');
  return sig === '\x00\x01\x00\x00' || sig === 'OTTO' || sig === 'true' || sig === 'ttcf';
}

export async function fontFamilyOf(buf, ext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-font-'));
  try {
    const f = path.join(dir, `f.${ext}`);
    await fs.writeFile(f, buf);
    const out = await run('fc-scan', ['--format', '%{family}\n', f]);
    return (out || '').split('\n')[0].split(',')[0].trim() || null;
  } finally { fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

const fontsDir = (userId) => path.join(os.homedir(), '.local', 'share', 'fonts', `to-${String(userId).slice(0, 8)}`);
const installed = new Set();

// Garante que as fontes enviadas pela terapeuta estejam instaladas (o disco do servidor é recriado a cada publicação).
export async function ensureUserFonts(userId) {
  const s = await getSettings(userId);
  const list = s.document?.fonts || [];
  const pending = list.filter((f) => !installed.has(f.file_id));
  if (!pending.length) return;
  const dir = fontsDir(userId);
  await fs.mkdir(dir, { recursive: true });
  for (const f of pending) {
    try {
      const file = await getFile(userId, f.file_id);
      await fs.writeFile(path.join(dir, `${f.file_id}.${(file.filename.split('.').pop() || 'ttf').toLowerCase()}`), file.buffer);
      installed.add(f.file_id);
    } catch (e) { log('error', 'font install failed', { error: e.message }); }
  }
  await run('fc-cache', ['-f', dir], 60000);
  families = null;
}

export async function removeUserFontFile(userId, fileId) {
  const dir = fontsDir(userId);
  for (const ext of ['ttf', 'otf', 'ttc']) await fs.rm(path.join(dir, `${fileId}.${ext}`), { force: true }).catch(() => {});
  installed.delete(fileId);
  await run('fc-cache', ['-f', dir], 60000);
  families = null;
}
