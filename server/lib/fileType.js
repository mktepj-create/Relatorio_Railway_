// Identifica o tipo real de um arquivo pelo conteúdo (não pela extensão ou pelo que o navegador declara).
const starts = (b, sig, off = 0) => b.length >= off + sig.length && sig.every((x, i) => b[off + i] === x);

export function sniffFile(buffer, filename = '') {
  const b = buffer || Buffer.alloc(0);
  const ext = (String(filename).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return { kind: 'pdf', mime: 'application/pdf' };
  if (starts(b, [0xff, 0xd8, 0xff])) return { kind: 'image', mime: 'image/jpeg' };
  if (starts(b, [0x89, 0x50, 0x4e, 0x47])) return { kind: 'image', mime: 'image/png' };
  if (b.subarray(0, 4).toString('latin1') === 'GIF8') return { kind: 'image', mime: 'image/gif' };
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return { kind: 'image', mime: 'image/webp' };
  if (starts(b, [0x49, 0x49, 0x2a, 0x00]) || starts(b, [0x4d, 0x4d, 0x00, 0x2a])) return { kind: 'image', mime: 'image/tiff' };
  if (b.subarray(4, 8).toString('latin1') === 'ftyp' && /^(heic|heix|mif1|msf1|hevc)/.test(b.subarray(8, 12).toString('latin1'))) return { kind: 'image', mime: 'image/heic' };
  if (starts(b, [0x50, 0x4b, 0x03, 0x04])) {
    const head = b.subarray(0, Math.min(b.length, 4000)).toString('latin1');
    if (ext === 'odt' || /mimetypeapplication\/vnd\.oasis\.opendocument\.text/.test(head)) return { kind: 'office', mime: 'application/vnd.oasis.opendocument.text' };
    if (ext === 'xlsx') return { kind: 'office', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    if (ext === 'pptx') return { kind: 'office', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' };
    if (ext === 'docx' || head.includes('word/')) return { kind: 'office', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
    return { kind: 'zip', mime: 'application/zip' };
  }
  if (starts(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return { kind: 'office', mime: ext === 'xls' ? 'application/vnd.ms-excel' : 'application/msword' };
  if (b.subarray(0, 5).toString('latin1') === '{\\rtf') return { kind: 'office', mime: 'application/rtf' };
  if (['ttf', 'otf', 'woff', 'woff2'].includes(ext)) return { kind: 'font', mime: `font/${ext}` };
  // Texto simples (sem bytes nulos) só para extensões de texto; HTML/SVG/JS nunca são servidos como tal.
  if (['txt', 'csv', 'md'].includes(ext) && !b.subarray(0, 8000).includes(0)) return { kind: 'text', mime: 'text/plain; charset=utf-8' };
  return null;
}

// Tipo seguro para guardar/servir: o detectado; se desconhecido, binário genérico (nunca html/svg/script).
export function safeMime(buffer, filename, claimed = '') {
  const s = sniffFile(buffer, filename);
  if (s) return s.mime;
  if (/^(application\/(octet-stream|x-tobackup)|font\/)/.test(claimed)) return claimed;
  return 'application/octet-stream';
}

export const INLINE_SAFE = /^(application\/pdf|image\/(jpeg|png|gif|webp))$/;
