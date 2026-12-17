// Fontes enviadas pela terapeuta (para o PDF sair com a mesma fonte do modelo).
import express from 'express';
import multer from 'multer';
import { ah, badRequest } from '../lib/http.js';
import { audit } from '../lib/audit.js';
import { saveFile, deleteFile, isUuid } from '../services/repo.js';
import { getSettings, updateSettings, saveSettings } from '../services/settings.js';
import { isFontFile, fontFamilyOf, ensureUserFonts, removeUserFontFile } from '../services/fonts.js';

export const fontsRouter = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 12 } });

fontsRouter.get('/', ah(async (req, res) => {
  const s = await getSettings(req.user.id);
  res.json((s.document?.fonts || []).map(({ file_id, family, filename }) => ({ file_id, family, filename })));
}));

fontsRouter.post('/', upload.array('files', 12), ah(async (req, res) => {
  const files = req.files || [];
  if (!files.length) throw badRequest('Selecione os arquivos da fonte (.ttf ou .otf).');
  const s = await getSettings(req.user.id);
  const list = [...(s.document?.fonts || [])];
  const added = [];
  for (const f of files) {
    const filename = Buffer.from(f.originalname, 'latin1').toString('utf8');
    const ext = (filename.toLowerCase().match(/\.(ttf|otf|ttc)$/) || [])[1];
    if (!ext || !isFontFile(f.buffer)) throw badRequest(`"${filename}" não é um arquivo de fonte válido. Envie .ttf ou .otf (por exemplo, da pasta Fontes do seu computador).`);
    const family = await fontFamilyOf(f.buffer, ext);
    if (!family) throw badRequest(`Não foi possível reconhecer a fonte "${filename}".`);
    const saved = await saveFile(req.user.id, { filename, mime: ext === 'otf' ? 'font/otf' : 'font/ttf', buffer: f.buffer });
    list.push({ file_id: saved.id, family, filename });
    added.push({ family, filename });
  }
  await updateSettings(req.user.id, { document: { fonts: list } });
  await ensureUserFonts(req.user.id);
  await audit(req, 'settings.fonts_upload', 'settings', null, { count: added.length });
  res.status(201).json({ added, fonts: list.map(({ file_id, family, filename }) => ({ file_id, family, filename })) });
}));

fontsRouter.delete('/:fid', ah(async (req, res) => {
  if (!isUuid(req.params.fid)) throw badRequest('Fonte inválida.');
  const s = await getSettings(req.user.id);
  const list = (s.document?.fonts || []).filter((f) => f.file_id !== req.params.fid);
  s.document.fonts = list;
  await saveSettings(req.user.id, s);
  await deleteFile(req.user.id, req.params.fid);
  await removeUserFontFile(req.user.id, req.params.fid);
  res.json({ ok: true });
}));
