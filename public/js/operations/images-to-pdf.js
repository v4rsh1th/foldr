// Builds a PDF from pictures, one per page. JPEGs and PNGs are embedded as
// they are (a JPEG's compressed data is copied byte for byte, so nothing is
// lost); other formats arrive already converted by the image worker.

import { PDFDocument } from '../../vendor/pdf-lib@1.17.1/pdf-lib.esm.min.js';
import { layoutImagePage } from '../core/image-pdf.js';
import { PdfOperationError, savePdf, verifyOutput } from './common.js';

/**
 * `images`: [{ kind: 'jpeg' | 'png', bytes, name? }] in page order.
 * Returns { bytes, pageCount }.
 */
export async function buildImagesDocument(images, { pageSize = 'image', margin = 'none', title, onProgress = () => {} } = {}) {
  if (!images.length) throw new PdfOperationError('no-pages', 'Add at least one image to create a PDF.');
  const doc = await PDFDocument.create({ updateMetadata: false });
  const pageSizes = [];
  for (const [index, image] of images.entries()) {
    onProgress({ phase: 'write', label: `Adding image ${index + 1} of ${images.length}`, done: index, total: images.length });
    let embedded;
    try {
      const bytes = new Uint8Array(image.bytes);
      embedded = image.kind === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    } catch (error) {
      const which = image.name ? `“${image.name}”` : 'One of the images';
      throw new PdfOperationError('invalid-image', `${which} couldn’t be added to the PDF. It may be damaged. Remove it and try again.`, error);
    }
    const placement = layoutImagePage(embedded.width, embedded.height, { pageSize, margin });
    const page = doc.addPage([placement.pageWidth, placement.pageHeight]);
    page.drawImage(embedded, placement);
    pageSizes.push({ width: placement.pageWidth, height: placement.pageHeight });
  }
  const now = new Date();
  if (title) doc.setTitle(title);
  doc.setCreator('Foldr Images to PDF');
  doc.setProducer('Foldr (pdf-lib)');
  doc.setCreationDate(now);
  doc.setModificationDate(now);
  onProgress({ phase: 'write', label: 'Writing the PDF', done: images.length, total: images.length });
  const bytes = await savePdf(doc);
  onProgress({ phase: 'verify', label: 'Checking the result' });
  await verifyOutput(bytes, { pageCount: images.length, pageSizes });
  return { bytes, pageCount: images.length };
}
