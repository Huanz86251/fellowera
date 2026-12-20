import { joinConvertedPdfs, openPageExtractionSource, preparePageExtraction, preparePdfAssembly, prepareProtectedPageExtraction, prepareSameDocumentPageCopies,
  readSplitBookmarks, repairDeletedPageRelations, scanPageAssemblySource, scanPageInsertionRelations, transferPageTags } from './tagged-pages.js';
import { replacePdfPages } from './page-replacement.js';
import { prepareProtectedLayerSource } from './protected-extract-layers.js';

let extractFromSource;
let protectedLayerSource;
let protectedCopy;

self.onmessage = async ({ data: { id, action, payload } }) => {
  try {
    let value;
    switch (action) {
      case 'join-converted':
        value = { bytes: await joinConvertedPdfs(payload.files, progress => self.postMessage({ id, progress })) };
        break;
      case 'split-bookmarks':
        self.postMessage({ id, value: await readSplitBookmarks(payload.source) });
        return;
      case 'scan-assembly':
        self.postMessage({ id, value: await scanPageAssemblySource(payload.source) });
        return;
      case 'scan-insertion-relations':
        self.postMessage({ id, value: await scanPageInsertionRelations(payload.sources) });
        return;
      case 'open-extraction':
        extractFromSource = await openPageExtractionSource(payload);
        self.postMessage({ id, value: true });
        return;
      case 'extract-open': value = await extractFromSource(payload.bytes, payload.indices); break;
      case 'extract': value = await preparePageExtraction(payload.bytes, payload); break;
      case 'open-protected-layer-source': {
        const { openQpdf } = await import('./qpdf-engine.js');
        protectedLayerSource = await prepareProtectedLayerSource(await openQpdf(payload.engine), payload);
        self.postMessage({ id, value: true });
        return;
      }
      case 'extract-protected-copy':
        value = await prepareProtectedPageExtraction(payload.bytes, payload.navigation, protectedLayerSource, payload.indices);
        break;
      case 'replace': value = await replacePdfPages(payload.bytes, payload); break;
      case 'repair-deleted-page-relations': value = await repairDeletedPageRelations(payload.bytes, payload.deleted, payload.repairNavigation); break;
      case 'open-protected-layer-copy': {
        protectedCopy = undefined;
        const { openQpdf } = await import('./qpdf-engine.js');
        const { openProtectedLayerCopy, protectedLayerCopyByteLimit, protectedLayerCopyError } = await import('./protected-copy-layers.js');
        if (!payload.source?.size || payload.source.size > protectedLayerCopyByteLimit) throw protectedLayerCopyError();
        const qpdf = await openQpdf(payload.engine);
        const prepared = openProtectedLayerCopy(qpdf, await payload.source.arrayBuffer(), payload);
        if (prepared) protectedCopy = { qpdf, prepared };
        self.postMessage({ id, value: Boolean(prepared) });
        return;
      }
      case 'protected-layer-copy': {
        const { repairProtectedLayerCopy } = await import('./protected-copy-layers.js');
        const saved = protectedCopy;
        protectedCopy = undefined;
        value = repairProtectedLayerCopy(saved?.qpdf, saved?.prepared, payload);
        break;
      }
      case 'copy-within-document':
        value = await prepareSameDocumentPageCopies(payload.bytes, payload.source, payload.mapping, payload.repairCalculations);
        break;
      case 'assemble': value = await preparePdfAssembly(payload.bytes, payload.sources, payload.options); break;
      default: value = await transferPageTags(payload.bytes, payload.sources, payload.layerReceiver);
    }
    self.postMessage({ id, value }, value.bytes ? [value.bytes.buffer] : []);
  } catch (issue) {
    const isProtectedCopy = action === 'open-protected-layer-copy' || action === 'protected-layer-copy';
    const name = action === 'replace' ? 'PageReplacementError' : isProtectedCopy && issue.name === 'NotAllowedError' ? 'NotAllowedError' :
      ['ExtractBookmarksError', 'ExtractSourceError', 'ExtractLayersError', 'InsertLinksError', 'CopiedWebLinksError',
        'CopiedFormResetError', 'CopiedFormCalculationError', 'PageCopyLayerError', 'PageAssemblyLayerError',
        'PageInsertionLayerError', 'PageInsertionSourceError'].includes(issue.name) ? issue.name : 'TagTransferError';
    self.postMessage({ id, error: { name, message: issue.message } });
  }
};
