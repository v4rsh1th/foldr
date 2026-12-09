// Lays recognised text over the pages of an existing PDF, making scanned
// pages searchable. Each text layer is a one-page, text-only PDF from
// Tesseract (every word in invisible text), drawn over its page as a Form
// XObject. Nothing else in the document changes: its pages, images,
// bookmarks, links and forms are kept as they were.

import {
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  drawObject,
} from '../../vendor/pdf-lib@1.17.1/pdf-lib.esm.min.js';
import { textLayerMatrix } from '../core/ocr-pdf.js';
import { PdfOperationError, normalizeAngle, savePdf, stampModified, verifyOutput } from './common.js';

/**
 * `layers`: [{ pageIndex, bytes }] where `bytes` is a text-only PDF page
 * recognised from the page drawn upright. Returns { bytes, pageCount }.
 */
export async function addTextLayers(doc, layers, { onProgress = () => {} } = {}) {
  const pages = doc.getPages();
  for (const [index, { pageIndex, bytes }] of layers.entries()) {
    onProgress({ phase: 'write', label: `Adding text to page ${pageIndex + 1}`, done: index, total: layers.length });
    const page = pages[pageIndex];
    if (!page) throw new RangeError(`No page ${pageIndex}`);
    let layer;
    try {
      [layer] = await doc.embedPdf(new Uint8Array(bytes), [0]);
    } catch (error) {
      throw new PdfOperationError('invalid-text-layer', `The text recognised on page ${pageIndex + 1} couldn’t be added to the PDF. Please try again.`, error);
    }
    const box = page.getCropBox();
    const matrix = textLayerMatrix(box, normalizeAngle(page.getRotation().angle), layer.width, layer.height);
    // pdf-lib wraps the page's existing content in q/Q before these are
    // added, so whatever state that content leaves behind can't move the text.
    const name = page.node.newXObject('FoldrText', layer.ref);
    page.pushOperators(
      pushGraphicsState(),
      concatTransformationMatrix(...matrix),
      drawObject(name),
      popGraphicsState(),
    );
  }
  stampModified(doc);
  onProgress({ phase: 'write', label: 'Writing the PDF', done: layers.length, total: layers.length });
  const pageCount = pages.length;
  const output = await savePdf(doc);
  onProgress({ phase: 'verify', label: 'Checking the result' });
  await verifyOutput(output, { pageCount });
  return { bytes: output, pageCount };
}
