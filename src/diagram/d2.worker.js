import { D2 } from '@d2lang/d2';
import { planD2Drawing } from './d2-drawing.js';

function sourceIssue(error) {
  const message = error?.message ?? '';
  try {
    const [first] = JSON.parse(message);
    const line = Number(first?.errmsg?.match(/(?:^|\n)index:(\d+):\d+:/)?.[1]);
    return { code: 'd2Syntax', ...(line > 0 && { line }) };
  } catch {
    return { code: 'd2Engine' };
  }
}

function collectBoards(diagram, graph, limit) {
  const boards = [];
  const pending = [{ drawing: diagram, layout: graph }];
  while (pending.length) {
    const board = pending.pop();
    const { drawing, layout, name } = board;
    if (!drawing) continue;
    if (!drawing.isFolderOnly && drawing.shapes?.length) {
      boards.push(board);
      if (boards.length > limit) break;
    }
    // The stack visits layers, scenarios and steps in their original order.
    for (const key of ['steps', 'scenarios', 'layers']) {
      const children = drawing[key] ?? [];
      for (let index = children.length - 1; index >= 0; index--) {
        const child = children[index];
        const childName = child?.name?.trim();
        pending.push({ drawing: child, layout: layout?.[key]?.[index],
          name: name && childName ? name + ' / ' + childName : childName });
      }
    }
  }
  return boards;
}

async function layout(compiler, { source, available, limit, insert }, objectsReady) {
  const { diagram, graph } = await compiler.compile(source, { layout: 'elk' });
  objectsReady();
  const boards = collectBoards(diagram, graph, limit);
  if (!boards.length) return { issue: { code: 'd2Empty' } };
  if (!insert && boards.length > limit) return { issue: { code: 'd2Pages' } };
  const pages = [];
  for (const { drawing, layout, name } of insert ? boards.slice(0, 1) : boards) {
    const plan = planD2Drawing(drawing, layout, available);
    if (plan.issue) return { issue: { ...plan.issue, ...(name && { page: name }) } };
    pages.push({ ...plan, name });
  }
  if (insert && boards.length > 1) pages[0].notes.push({ code: 'd2ExtraPages', count: boards.length - 1 });
  return { pages };
}

// The pinned browser wrapper selects its browser worker messaging branch through window.
self.window = self;
self.onmessage = async ({ data: { id, payload } }) => {
  self.postMessage({ id, progress: { phase: 'layout' } });
  const compiler = new D2();
  let value;
  try { value = await layout(compiler, payload, () => self.postMessage({ id, progress: { phase: 'objects' } })); }
  catch (error) { value = { issue: sourceIssue(error) }; }
  finally { await compiler.dispose(); }
  self.postMessage({ id, value });
};
