import { bookmarkJsonLimit, bookmarkTransferLimit, portableBookmarkView, readBookmarkArchive } from './bookmark-archive.js';
import { pageImportFileLimit, readPageImportBookmarks } from './edit/page-source-preview.js';
import { startPdf } from './engine.js';
import { isPdf } from '../shared/io.js';
import { bookmarkTargetPageLimit, scanBookmarkPages } from './bookmark-page-evidence.js';

export async function readTransferSource(file, signal, onPage) {
  if (/\.json$/iu.test(file.name) || file.type === 'application/json') {
    if (file.size > bookmarkJsonLimit) throw new Error('Choose a bookmark JSON file of 12 MiB or less.');
    const content = await file.text();
    signal.throwIfAborted();
    return readBookmarkArchive(content);
  }
  if (file.size > pageImportFileLimit) throw new Error('Choose a PDF of 64 MiB or less.');
  if (!await isPdf(file)) throw new Error('Choose a PDF or a supported bookmark JSON file.');
  const reader = startPdf(file, signal);
  try {
    const info = await reader.info;
    if (!info.extractAllowed) throw new Error('This PDF restricts copying its bookmarks.');
    const { items, incomplete } = await readPageImportBookmarks(file, reader, signal, { describeUnsupported: true });
    if (incomplete || items.length > bookmarkTransferLimit) throw new Error('Choose a complete source outline with up to 5,000 bookmarks.');
    const entries = items.map((entry) => {
      const destination = portableBookmarkView(entry.destination);
      return { ...entry, destination, unsupported: entry.unsupported || Boolean(entry.pageNumber && !destination) };
    });
    const numbers = [...new Set(entries.flatMap(({ pageNumber, unsupported }) => pageNumber && !unsupported ? [pageNumber] : []))].sort((a, b) => a - b);
    const labels = await reader.pageLabels().catch(() => null);
    const { pages } = await scanBookmarkPages(reader, numbers.slice(0, bookmarkTargetPageLimit), [], signal, onPage, { labels });
    const evidence = [...pages, ...numbers.slice(bookmarkTargetPageLimit).map((number) => ({ number, label: labels?.[number - 1] }))];
    return { items: entries, evidence, kind: 'pdf', reader };
  } catch (error) {
    reader.close();
    throw error;
  }
}
