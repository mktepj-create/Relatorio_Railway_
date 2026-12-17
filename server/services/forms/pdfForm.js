// Formulários PDF preenchíveis (AcroForm): leitura dos campos, cópia em branco, preenchimento e leitura de volta.
// O arquivo original nunca é redesenhado: só os valores dos campos mudam.
import { PDFDocument, PDFTextField, PDFCheckBox, PDFRadioGroup, PDFDropdown, PDFOptionList, PDFName, StandardFonts, PDFRef, PDFDict, PDFArray, PDFStream } from 'pdf-lib';
import { AppError } from '../../lib/http.js';

// Nomes PDF podem vir com escapes "#c3#a3" (UTF-8): "M#c3#a3e" → "Mãe".
export function decodePdfName(s) {
  const str = String(s ?? '');
  if (!str.includes('#')) return str;
  try {
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      if (str[i] === '#' && /^[0-9a-f]{2}$/i.test(str.slice(i + 1, i + 3))) { bytes.push(parseInt(str.slice(i + 1, i + 3), 16)); i += 2; } else bytes.push(...Buffer.from(str[i], 'utf8'));
    }
    return Buffer.from(bytes).toString('utf8');
  } catch { return str; }
}

export async function loadPdf(buffer) {
  try {
    return await PDFDocument.load(buffer, { ignoreEncryption: true, throwOnInvalidObject: false, updateMetadata: false });
  } catch {
    throw new AppError(400, 'Não foi possível abrir o PDF.');
  }
}

const kindOf = (f) => (f instanceof PDFRadioGroup ? 'radio' : f instanceof PDFCheckBox ? 'checkbox' : f instanceof PDFTextField ? 'text' : f instanceof PDFDropdown ? 'dropdown' : f instanceof PDFOptionList ? 'list' : 'other');

// Valores de exportação de cada widget de um grupo de opção (na ordem dos widgets na página).
function widgetStates(widget) {
  const ap = widget.dict.lookup(PDFName.of('AP'));
  const n = ap?.lookup?.(PDFName.of('N'));
  if (!n?.keys) return [];
  return n.keys().map((k) => decodePdfName(k.decodeText ? k.decodeText() : k.toString().replace(/^\//, ''))).filter((k) => k !== 'Off');
}

export async function inspectPdfForm(buffer) {
  const doc = await loadPdf(buffer);
  const pages = doc.getPages();
  const pageIndex = new Map(pages.map((p, i) => [p.ref.toString(), i]));
  const form = doc.getForm();
  const fields = [];
  let filled = 0;
  for (const f of form.getFields()) {
    const kind = kindOf(f);
    const widgets = f.acroField.getWidgets().map((w) => {
      const pref = w.P();
      let page = pref ? pageIndex.get(pref.toString()) : undefined;
      if (page === undefined) page = pages.findIndex((p) => (p.node.Annots()?.asArray() || []).some((a) => a.toString() === doc.context.getObjectRef(w.dict)?.toString()));
      const r = w.getRectangle();
      return { page: page < 0 ? 0 : page, x: r.x, y: r.y, w: r.width, h: r.height, states: kind === 'radio' || kind === 'checkbox' ? widgetStates(w) : [] };
    });
    const item = { name: f.getName(), kind, widgets };
    if (kind === 'radio') {
      item.options = f.getOptions().map(decodePdfName);
      const v = f.getSelected(); if (v) { filled++; item.value = decodePdfName(v); }
    } else if (kind === 'checkbox') {
      if (f.isChecked()) { filled++; item.value = true; }
    } else if (kind === 'text') {
      const v = f.getText(); if (v) { filled++; item.value = v; }
      item.maxLength = f.getMaxLength() || null;
      item.multiline = f.isMultiline();
    } else if (kind === 'dropdown' || kind === 'list') {
      item.options = f.getOptions();
      const v = f.getSelected(); if (v?.length) { filled++; item.value = v[0]; }
    }
    fields.push(item);
  }
  return { pageCount: pages.length, pageSizes: pages.map((p) => ({ w: p.getWidth(), h: p.getHeight() })), fields, filledCount: filled };
}

// Cópia com todos os campos limpos (o arquivo enviado continua guardado como está).
export async function blankPdfForm(buffer) {
  const doc = await loadPdf(buffer);
  const form = doc.getForm();
  for (const f of form.getFields()) {
    try {
      if (f instanceof PDFTextField) f.setText('');
      else if (f instanceof PDFCheckBox) f.uncheck();
      else if (f instanceof PDFRadioGroup) f.clear();
      else if (f instanceof PDFDropdown || f instanceof PDFOptionList) f.clear();
    } catch { /* campo sem aparência: ignora */ }
  }
  const font = await doc.embedFont(StandardFonts.Helvetica);
  try { form.updateFieldAppearances(font); } catch { /* mantém aparências originais */ }
  // Metadados XMP podem trazer dados de quem preencheu antes.
  try { doc.catalog.delete(PDFName.of('Metadata')); } catch { /* sem metadados */ }
  for (const k of ['Author', 'Keywords']) { try { doc.getInfoDict().delete(PDFName.of(k)); } catch { /* ok */ } }
  removeOrphans(doc);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

// Objetos que ficaram sem referência (ex.: aparências antigas com as respostas de outra criança) saem do arquivo.
export function removeOrphans(doc) {
  const ctx = doc.context;
  const seen = new Set();
  const stack = [];
  const push = (o) => { if (o) stack.push(o); };
  const ti = ctx.trailerInfo || {};
  push(ti.Root); push(ti.Info); push(ti.Encrypt); push(ti.ID);
  while (stack.length) {
    const o = stack.pop();
    if (o instanceof PDFRef) {
      const k = `${o.objectNumber} ${o.generationNumber}`;
      if (seen.has(k)) continue;
      seen.add(k);
      push(ctx.lookup(o));
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) push(v);
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) push(o.get(i));
    } else if (o instanceof PDFStream) {
      push(o.dict);
    }
  }
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(`${ref.objectNumber} ${ref.generationNumber}`)) { ctx.assign(ref, ctx.obj({})); removed++; } // esvazia sem apagar: numeração contínua e xref válida
  }
  return removed;
}

// Preenche campos: values = { [nomeDoCampo]: string | true | false }.
// Devolve o arquivo e a lista do que não pôde ser preenchido (nunca preenche "no chute").
export async function fillPdfForm(buffer, values) {
  const doc = await loadPdf(buffer);
  const form = doc.getForm();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const problems = [];
  const byName = new Map(form.getFields().map((f) => [f.getName(), f]));
  for (const [name, value] of Object.entries(values)) {
    const f = byName.get(name);
    if (!f) { problems.push({ field: name, problem: 'campo não existe no documento' }); continue; }
    try {
      if (f instanceof PDFTextField) {
        const text = String(value ?? '');
        const max = f.getMaxLength();
        if (max && text.length > max) { problems.push({ field: name, problem: `resposta maior que o limite do campo (${max} caracteres)` }); f.setText(text.slice(0, max)); }
        else f.setText(text);
      } else if (f instanceof PDFCheckBox) {
        if (value === true || value === 'true') f.check(); else f.uncheck();
      } else if (f instanceof PDFRadioGroup) {
        if (value === '' || value == null) { f.clear(); continue; }
        const raw = f.getOptions();
        const opt = raw.find((o) => decodePdfName(o) === String(value) || o === String(value));
        if (!opt) { problems.push({ field: name, problem: `opção "${value}" não existe no campo` }); continue; }
        f.select(opt);
      } else if (f instanceof PDFDropdown || f instanceof PDFOptionList) {
        if (value) f.select(String(value)); else f.clear();
      }
    } catch (e) { problems.push({ field: name, problem: `não foi possível preencher (${e.message})` }); }
  }
  try { form.updateFieldAppearances(font); } catch (e) { problems.push({ field: '*', problem: `aparência dos campos não atualizada (${e.message})` }); }
  return { buffer: Buffer.from(await doc.save({ useObjectStreams: false })), problems };
}

// Leitura de volta, do próprio arquivo gerado (base da auditoria técnica).
export async function readPdfForm(buffer) {
  const doc = await loadPdf(buffer);
  const out = {};
  for (const f of doc.getForm().getFields()) {
    if (f instanceof PDFTextField) out[f.getName()] = f.getText() || '';
    else if (f instanceof PDFCheckBox) out[f.getName()] = f.isChecked();
    else if (f instanceof PDFRadioGroup) out[f.getName()] = f.getSelected() ? decodePdfName(f.getSelected()) : '';
    else if (f instanceof PDFDropdown || f instanceof PDFOptionList) out[f.getName()] = f.getSelected()?.[0] || '';
  }
  return { values: out, pageCount: doc.getPageCount() };
}

// Largura do texto num campo de linha única (para apontar texto cortado).
export async function textOverflow(buffer, values) {
  const doc = await loadPdf(buffer);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const out = [];
  const byName = new Map(doc.getForm().getFields().map((f) => [f.getName(), f]));
  for (const [name, v] of Object.entries(values)) {
    const f = byName.get(name);
    if (!(f instanceof PDFTextField) || !v) continue;
    const wdg = f.acroField.getWidgets()[0];
    if (!wdg) continue;
    const r = wdg.getRectangle();
    const da = f.acroField.getDefaultAppearance?.() || '';
    const size = Number((da.match(/([\d.]+)\s+Tf/) || [])[1]) || 0;
    if (f.isMultiline()) {
      const sz = size || 10;
      const lines = String(v).split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(font.widthOfTextAtSize(l, sz) / Math.max(1, r.width - 4))), 0);
      if (lines * sz * 1.15 > r.height + 2) out.push({ field: name, problem: 'texto longo para o espaço do campo (pode ficar cortado na impressão)' });
    } else if (size > 0 && font.widthOfTextAtSize(String(v), size) > r.width - 2) {
      out.push({ field: name, problem: 'texto mais largo que o campo (pode aparecer cortado)' });
    }
  }
  return out;
}

// Impressão digital do conteúdo de cada página (sem os campos): prova de que o documento original não mudou.
export async function pageContentHashes(buffer) {
  const { createHash } = await import('node:crypto');
  const doc = await loadPdf(buffer);
  return doc.getPages().map((p) => {
    const h = createHash('sha256');
    const c = p.node.Contents();
    const parts = !c ? [] : (c.asArray ? c.asArray() : [c]);
    for (const ref of parts) {
      const s = doc.context.lookup(ref);
      const bytes = s?.getContents ? s.getContents() : s?.contents;
      if (bytes) h.update(Buffer.from(bytes));
    }
    return h.digest('hex');
  });
}
