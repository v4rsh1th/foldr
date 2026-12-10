// Sign & Fill: reads a PDF's form fields, fills them in, and draws
// signatures, text, dates and checkmarks onto its pages. Signatures are
// pictures (like ink on paper), not certificate-based digital signatures.

import {
  PDFName,
  PDFNumber,
  PDFTextField,
  PDFCheckBox,
  PDFRadioGroup,
  PDFDropdown,
  PDFOptionList,
  PDFSignature,
  StandardFonts,
  degrees,
  rgb,
} from '../../vendor/pdf-lib@1.17.1/pdf-lib.esm.min.js';
import { TEXT_BASELINE, TEXT_LINE_HEIGHT, canWriteWithStandardFont, displayToPdf, displaySize, placeOnPage } from '../core/sign-fill.js';
import { PdfOperationError, normalizeAngle, savePdf, stampModified, verifyOutput } from './common.js';

const HIDDEN_FLAG = 2;

function pageGeometry(page) {
  const { x, y, width, height } = page.getCropBox();
  return { box: { x, y, width, height }, rotation: normalizeAngle(page.getRotation().angle) };
}

function decodedText(dict, key) {
  const value = dict.lookup(PDFName.of(key));
  try {
    return value?.decodeText?.() ?? '';
  } catch {
    return '';
  }
}

function fieldKind(field) {
  if (field instanceof PDFTextField) return 'text';
  if (field instanceof PDFCheckBox) return 'checkbox';
  if (field instanceof PDFRadioGroup) return 'radio';
  if (field instanceof PDFDropdown) return 'dropdown';
  if (field instanceof PDFOptionList) return 'list';
  if (field instanceof PDFSignature) return 'signature';
  return null;
}

function fieldValue(field, kind) {
  switch (kind) {
    case 'text': return field.getText() ?? '';
    case 'checkbox': return field.isChecked();
    case 'radio': return field.getSelected() ?? null;
    case 'dropdown': return field.getSelected()[0] ?? '';
    case 'list': return field.getSelected();
    default: return null;
  }
}

/**
 * The document's pages (visible area and rotation) and its fillable form
 * fields, each with the places it shows on the pages. Fields of kinds
 * Foldr can't fill (push buttons) are left out; read-only fields are
 * included and marked. `xfaOnly` is true for forms that only work in Adobe
 * apps (XFA without regular fields).
 */
export function readForm(doc) {
  const pages = doc.getPages();
  const result = { pages: pages.map(pageGeometry), fields: [], xfaOnly: false };
  const acroForm = doc.catalog.lookup(PDFName.of('AcroForm'));
  if (!acroForm) return result;

  // Widgets are found through each page's annotations, which is where readers look.
  const pageOfAnnotation = new Map();
  pages.forEach((page, index) => {
    const annots = page.node.Annots();
    for (let i = 0; i < (annots?.size() ?? 0); i += 1) pageOfAnnotation.set(String(annots.get(i)), index);
  });
  const pageOfRef = new Map(pages.map((page, index) => [String(page.ref), index]));

  const form = doc.getForm();
  for (const field of form.getFields()) {
    const kind = fieldKind(field);
    if (!kind) continue;
    const kids = field.acroField.Kids();
    const refs = kids ? kids.asArray().map(String) : [String(field.ref)];
    const options = kind === 'radio' || kind === 'dropdown' || kind === 'list' ? field.getOptions() : [];
    const widgets = [];
    field.acroField.getWidgets().forEach((widget, index) => {
      const flags = widget.dict.lookup(PDFName.of('F'));
      if (flags instanceof PDFNumber && (flags.asNumber() & HIDDEN_FLAG)) return;
      const pageIndex = pageOfAnnotation.get(refs[index]) ?? pageOfRef.get(String(widget.P()));
      if (pageIndex === undefined) return;
      const rect = widget.getRectangle();
      widgets.push({
        pageIndex,
        rect: {
          x: Math.min(rect.x, rect.x + rect.width),
          y: Math.min(rect.y, rect.y + rect.height),
          width: Math.abs(rect.width),
          height: Math.abs(rect.height),
        },
        // A radio button's own option, by widget order.
        option: kind === 'radio' ? options[index] ?? null : undefined,
      });
    });
    if (!widgets.length) continue;
    const name = field.getName();
    result.fields.push({
      name,
      label: decodedText(field.acroField.dict, 'TU') || name.split('.').pop().replace(/\[\d+\]$/, ''),
      kind,
      value: fieldValue(field, kind),
      options,
      multiline: kind === 'text' && field.isMultiline(),
      maxLength: kind === 'text' ? field.getMaxLength() ?? null : null,
      editable: kind === 'dropdown' && field.isEditable(),
      multiple: kind === 'list' && field.isMultiselect(),
      readOnly: field.isReadOnly(),
      widgets,
    });
  }
  result.xfaOnly = result.fields.length === 0 && Boolean(acroForm.lookup?.(PDFName.of('XFA')));
  return result;
}

function fill(form, { name, value }) {
  const field = form.getFieldMaybe(name);
  if (!field) throw new PdfOperationError('missing-field', `The form field “${name}” couldn’t be found. Reload the PDF and try again.`);
  const kind = fieldKind(field);
  if (kind === 'text') {
    if (!canWriteWithStandardFont(value)) {
      throw new PdfOperationError('unsupported-text', `“${field.getName()}” contains characters that can’t be written into a form field. Use Latin letters, or add the text with the Text tool instead.`);
    }
    field.setText(value || undefined);
  } else if (kind === 'checkbox') {
    if (value) field.check(); else field.uncheck();
  } else if (kind === 'radio') {
    if (value) field.select(value); else field.clear();
  } else if (kind === 'dropdown') {
    if (value) field.select(value, field.isEditable()); else field.clear();
  } else if (kind === 'list') {
    if (value?.length) field.select(value); else field.clear();
  }
}

/**
 * `values`: [{ name, value }] for the fields the user changed.
 * `images`: { id: PNG bytes } for signatures, initials and checkmarks.
 * `items`: [{ type: 'image', imageId, pageIndex, rect } | { type: 'text', text, pageIndex, rect }]
 * with `rect` as fractions of the displayed page.
 * `flatten` turns the form into plain page content, so it can't be changed.
 * Returns { bytes, pageCount }.
 */
export async function signAndFill(doc, { values = [], images = {}, items = [], flatten = false }, { onProgress = () => {} } = {}) {
  const pages = doc.getPages();
  const hasForm = Boolean(doc.catalog.lookup(PDFName.of('AcroForm')));
  if (hasForm && (values.length || flatten)) {
    onProgress({ phase: 'process', label: 'Filling in the form' });
    const form = doc.getForm();
    for (const entry of values) fill(form, entry);
    // Readers that understand XFA would otherwise show the form without these values.
    form.deleteXFA();
    if (flatten) {
      try {
        form.flatten();
      } catch (error) {
        throw new PdfOperationError('flatten-failed', 'This form couldn’t be locked. Turn off “Lock the form” and try again.', error);
      }
    }
  }

  const embedded = new Map();
  let font = null;
  for (const [index, item] of items.entries()) {
    onProgress({ phase: 'process', label: `Adding item ${index + 1} of ${items.length}`, done: index, total: items.length });
    const page = pages[item.pageIndex];
    if (!page) throw new RangeError(`No page ${item.pageIndex}`);
    const { box, rotation } = pageGeometry(page);
    if (item.type === 'image') {
      if (!embedded.has(item.imageId)) {
        try {
          embedded.set(item.imageId, await doc.embedPng(new Uint8Array(images[item.imageId])));
        } catch (error) {
          throw new PdfOperationError('invalid-image', 'A signature couldn’t be added to the PDF. Remove it, create it again and try again.', error);
        }
      }
      const placement = placeOnPage(box, rotation, item.rect);
      page.drawImage(embedded.get(item.imageId), { ...placement, rotate: degrees(placement.rotate) });
    } else if (item.type === 'text') {
      if (!canWriteWithStandardFont(item.text)) throw new RangeError('Text items must be written with the standard font');
      font ??= await doc.embedFont(StandardFonts.Helvetica);
      const size = displaySize(box, rotation);
      const fontSize = (item.rect.height * size.height) / TEXT_LINE_HEIGHT;
      const anchor = displayToPdf(box, rotation, item.rect.left * size.width, (1 - item.rect.top - item.rect.height) * size.height + TEXT_BASELINE * fontSize);
      page.drawText(item.text, { ...anchor, size: fontSize, font, color: rgb(0, 0, 0), rotate: degrees(rotation) });
    } else {
      throw new RangeError(`Unknown item ${item.type}`);
    }
  }

  stampModified(doc);
  onProgress({ phase: 'write', label: 'Writing the PDF' });
  const bytes = await savePdf(doc);
  onProgress({ phase: 'verify', label: 'Checking the result' });
  await verifyOutput(bytes, { pageCount: pages.length });
  return { bytes, pageCount: pages.length };
}
