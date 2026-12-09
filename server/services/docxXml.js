// Utilitários para ler e escrever o XML do Word (WordprocessingML).
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

export const parseXml = (xml) => new DOMParser().parseFromString(xml, 'text/xml');
export const serializeXml = (doc) => new XMLSerializer().serializeToString(doc);

export const kids = (node, name) => {
  const out = [];
  for (let c = node?.firstChild; c; c = c.nextSibling) if (c.nodeType === 1 && (!name || c.nodeName === name)) out.push(c);
  return out;
};
export const kid = (node, name) => kids(node, name)[0] || null;
export const desc = (node, name) => (node ? Array.from(node.getElementsByTagName(name)) : []);
export const attr = (node, name) => node?.getAttribute?.(name) ?? null;

export function bodyOf(doc) {
  return desc(doc, 'w:body')[0];
}

export function paragraphText(p) {
  let t = '';
  const walk = (n) => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType !== 1) continue;
      if (c.nodeName === 'w:t') t += c.textContent;
      else if (c.nodeName === 'w:tab') t += '\t';
      else if (c.nodeName === 'w:br' || c.nodeName === 'w:cr') t += '\n';
      else if (c.nodeName === 'w:del' || c.nodeName === 'w:instrText') continue;
      else walk(c);
    }
  };
  walk(p);
  return t;
}

export function styleMap(stylesXml) {
  const map = {};
  if (!stylesXml) return { map, defaults: {} };
  const doc = parseXml(stylesXml);
  for (const s of desc(doc, 'w:style')) {
    const id = attr(s, 'w:styleId');
    const name = attr(kid(s, 'w:name'), 'w:val') || id;
    const rPr = kid(s, 'w:rPr');
    const pPr = kid(s, 'w:pPr');
    map[id] = {
      id, name, type: attr(s, 'w:type'), basedOn: attr(kid(s, 'w:basedOn'), 'w:val'),
      bold: !!rPr && !!kid(rPr, 'w:b') && attr(kid(rPr, 'w:b'), 'w:val') !== '0' && attr(kid(rPr, 'w:b'), 'w:val') !== 'false',
      size: rPr && kid(rPr, 'w:sz') ? Number(attr(kid(rPr, 'w:sz'), 'w:val')) / 2 : null,
      outline: pPr && kid(pPr, 'w:outlineLvl') ? Number(attr(kid(pPr, 'w:outlineLvl'), 'w:val')) : null,
    };
  }
  const dd = desc(doc, 'w:docDefaults')[0];
  const rFonts = dd ? desc(dd, 'w:rFonts')[0] : null;
  const sz = dd ? desc(dd, 'w:sz')[0] : null;
  return { map, defaults: { font: attr(rFonts, 'w:ascii') || attr(rFonts, 'w:hAnsi') || null, size: sz ? Number(attr(sz, 'w:val')) / 2 : null } };
}

// Lê os atributos visíveis de um parágrafo, considerando o estilo.
export function paragraphInfo(p, styles) {
  const pPr = kid(p, 'w:pPr');
  const styleId = attr(kid(pPr, 'w:pStyle'), 'w:val');
  const st = styleId ? styles.map[styleId] : null;
  const runs = desc(p, 'w:r').filter((r) => desc(r, 'w:t').some((t) => t.textContent.trim()));
  const runBold = (r) => {
    const b = kid(kid(r, 'w:rPr'), 'w:b');
    if (b) return !['0', 'false'].includes(attr(b, 'w:val'));
    return null;
  };
  const boldVals = runs.map(runBold);
  const styleBold = !!(st?.bold || (st?.basedOn && styles.map[st.basedOn]?.bold));
  const bold = runs.length > 0 && boldVals.every((v) => v === true || (v === null && styleBold));
  const szNode = runs.length ? kid(kid(runs[0], 'w:rPr'), 'w:sz') : null;
  const size = szNode ? Number(attr(szNode, 'w:val')) / 2 : (st?.size || styles.defaults.size || null);
  const fontNode = runs.length ? kid(kid(runs[0], 'w:rPr'), 'w:rFonts') : null;
  return {
    styleId, styleName: st?.name || null,
    heading: /heading|t[ií]tulo|title/i.test(st?.name || styleId || '') || st?.outline != null,
    bold, size, font: attr(fontNode, 'w:ascii') || null,
    align: attr(kid(pPr, 'w:jc'), 'w:val') || null,
    isList: !!(pPr && kid(pPr, 'w:numPr')),
    hasDrawing: desc(p, 'w:drawing').length > 0 || desc(p, 'w:pict').length > 0,
  };
}

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[.:;]+$/, '');
export const normTitle = norm;

// Substitui o texto de um parágrafo clonado mantendo pPr e a formatação do primeiro run.
export function setParagraphRuns(doc, p, runs) {
  const firstRun = desc(p, 'w:r').find((r) => desc(r, 'w:t').length) || desc(p, 'w:r')[0];
  const baseRPr = firstRun ? kid(firstRun, 'w:rPr') : null;
  for (const c of kids(p)) if (c.nodeName !== 'w:pPr') p.removeChild(c);
  for (const run of runs) {
    const r = doc.createElementNS(W, 'w:r');
    let rPr = baseRPr ? baseRPr.cloneNode(true) : null;
    if (run.bold !== undefined || run.color || run.italic) {
      if (!rPr) rPr = doc.createElementNS(W, 'w:rPr');
      if (run.bold !== undefined) {
        for (const b of kids(rPr, 'w:b')) rPr.removeChild(b);
        for (const b of kids(rPr, 'w:bCs')) rPr.removeChild(b);
        const b = doc.createElementNS(W, 'w:b');
        if (!run.bold) b.setAttribute('w:val', '0');
        rPr.insertBefore(b, rPr.firstChild);
      }
      if (run.italic) rPr.appendChild(doc.createElementNS(W, 'w:i'));
      if (run.color) { const c = doc.createElementNS(W, 'w:color'); c.setAttribute('w:val', run.color); rPr.appendChild(c); }
    }
    if (rPr) r.appendChild(rPr);
    const parts = String(run.text).split('\t');
    parts.forEach((part, i) => {
      if (i > 0) r.appendChild(doc.createElementNS(W, 'w:tab'));
      const t = doc.createElementNS(W, 'w:t');
      t.setAttribute('xml:space', 'preserve');
      t.appendChild(doc.createTextNode(part));
      r.appendChild(t);
    });
    p.appendChild(r);
  }
  return p;
}

// Converte uma linha com **negrito** em runs.
export function inlineRuns(line) {
  const runs = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0, m;
  while ((m = re.exec(line))) {
    if (m.index > last) runs.push({ text: line.slice(last, m.index) });
    runs.push({ text: m[1], bold: true });
    last = re.lastIndex;
  }
  if (last < line.length) runs.push({ text: line.slice(last) });
  return runs.length ? runs : [{ text: '' }];
}
