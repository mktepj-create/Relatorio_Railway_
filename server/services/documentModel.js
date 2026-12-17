// Monta o modelo do documento (título, seções, assinatura) e o exporta em Word.
import { getFile } from './repo.js';
import { buildFromTemplate, buildFromScratch } from './docxBuilder.js';
import { ageAt, kindLabel } from '../../shared/schema.js';
import { defaultSectionsFor } from '../ai/tasks.js';
import { log } from '../lib/http.js';
import { captureDocxFormatting } from './templateParser.js';

const fmt = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

export const DEFAULT_ID_FIELDS = ['Nome', 'Data de nascimento', 'Idade', 'Responsáveis', 'Diagnóstico informado', 'Data da avaliação', 'Terapeuta responsável'];

// Preenche os campos de identificação diretamente do cadastro — sem IA, sem risco de invenção.
export function identificationText(fields, patient, report, settings) {
  const pending = [];
  const prof = settings.profile || {};
  const council = [prof.council, prof.councilNumber].filter(Boolean).join(' ');
  const guardians = (patient.guardians || []).filter((g) => g.name);
  const byRel = (re) => guardians.filter((g) => re.test(g.relation || '')).map((g) => g.name).join(', ');
  const lines = fields.map((label) => {
    const l = label.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    let v = '';
    if (/nascimento/.test(l)) v = fmt(patient.birthDate);
    else if (/idade/.test(l)) v = ageAt(patient.birthDate, report.assessment_date || new Date())?.text || '';
    else if (/\bmae\b|genitora/.test(l)) v = byRel(/m[ãa]e|genitora/i);
    else if (/\bpai\b|genitor\b/.test(l)) v = byRel(/pai|genitor$/i);
    else if (/respons|filia|familia/.test(l)) v = guardians.map((g) => `${g.name}${g.relation ? ` (${g.relation})` : ''}`).join('; ');
    else if (/diagn|cid|hipotese/.test(l)) v = patient.diagnosis || 'Não informado';
    else if (/escola|institui/.test(l)) v = patient.school || '';
    else if (/terapeuta|profissional|avaliador|responsavel tecnic/.test(l)) v = [prof.name, council].filter(Boolean).join(' – ');
    else if (/frequ/.test(l)) v = patient.frequency || '';
    else if (/inicio|admiss/.test(l)) v = fmt(patient.startDate);
    else if (/periodo/.test(l)) v = [fmt(report.values?.['periodo.inicio']), fmt(report.values?.['periodo.fim'])].filter(Boolean).join(' a ');
    else if (/data/.test(l)) v = fmt(report.assessment_date);
    else if (/sexo|genero/.test(l)) v = patient.sex || '';
    else if (/encaminh/.test(l)) v = (report.values?.['contexto.encaminhamento'] || '').split('\n')[0].slice(0, 200);
    else if (/nome|paciente|crianca|cliente/.test(l)) v = patient.name || patient.identifier || '';
    if (!v) pending.push(`Identificação: o campo "${label}" não tem dado correspondente no cadastro.`);
    return `${label.replace(/:$/, '')}: ${v || '—'}`;
  });
  return { text: lines.join('\n'), pending };
}

export function dateLine(settings, date) {
  const d = date ? new Date(`${String(date).slice(0, 10)}T12:00:00`) : new Date();
  const city = settings.profile?.city;
  return `${city ? `${city}, ` : ''}${d.getDate()} de ${MONTHS[d.getMonth()]} de ${d.getFullYear()}.`;
}

export function signatureLines(settings) {
  const p = settings.profile || {};
  return [p.name, p.profession || 'Terapeuta Ocupacional', [p.council, p.councilNumber].filter(Boolean).join(' '), p.specialties].filter(Boolean);
}

// Seções do documento na ordem do modelo (ou padrão), mescladas com o conteúdo atual.
export function orderedSections(template, content, kind) {
  const tplSecs = template?.structure?.sections?.filter((s) => s.type !== 'assinatura');
  const base = tplSecs?.length ? tplSecs : [{ key: 'identificacao', title: 'Identificação', type: 'identificacao', level: 1 }, ...defaultSectionsFor(kind)];
  const byKey = Object.fromEntries((content?.sections || []).map((s) => [s.key, s]));
  const out = base.map((s) => ({ key: s.key, title: byKey[s.key]?.title || s.title, level: s.level || 1, type: s.type, content: byKey[s.key]?.content || '' }));
  // Seções extras adicionadas manualmente pela terapeuta permanecem, na ordem em que estão.
  for (const s of content?.sections || []) if (!out.some((o) => o.key === s.key)) out.push(s);
  return out;
}

export async function buildDocx({ userId, report, patient, template, settings }) {
  const sections = (report.content?.sections || []).filter((s) => !s.hidden);
  const sigImage = settings.document?.includeSignature && settings.document?.signatureFileId
    ? await getFile(userId, settings.document.signatureFileId).then((f) => f.buffer).catch(() => null) : null;
  const model = {
    title: report.content?.title || template?.structure?.document_title || kindLabel(report.kind).toUpperCase(),
    sections,
    draft: report.status !== 'aprovado',
    signature: settings.document?.includeSignature === false ? null : {
      dateLine: settings.document?.includeDateLine === false ? null : dateLine(settings, report.assessment_date),
      lines: signatureLines(settings), image: sigImage,
    },
  };
  if (template?.source_type === 'docx' && template.file_id && (template.formatting || template.blocks)) {
    try {
      const f = await getFile(userId, template.file_id);
      // Molde recalculado a partir do arquivo do modelo (inclui amostras por seção, tabela de identificação e fechamento).
      const formatting = template.blocks?.length && template.structure ? captureDocxFormatting(template.blocks, template.structure) : template.formatting;
      return await buildFromTemplate(f.buffer, formatting, model);
    } catch (e) {
      log('error', 'docx template build failed, falling back', { error: e.message });
    }
  }
  const logo = settings.document?.logoFileId ? await getFile(userId, settings.document.logoFileId).then((f) => f.buffer).catch(() => null) : null;
  const fonts = template?.fonts || {};
  return buildFromScratch(model, {
    fontFamily: settings.document?.fontFamily || fonts.default || 'Arial',
    fontSize: settings.document?.fontSize || fonts.size || 11,
    lineSpacing: settings.document?.lineSpacing || 1.5,
    headerText: settings.document?.headerText || '', footerText: settings.document?.footerText || '', logo, author: settings.profile?.name,
  });
}

export const fileSafe = (s) => String(s || 'documento').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w\s.-]/g, '').trim().replace(/\s+/g, '_').slice(0, 80);
