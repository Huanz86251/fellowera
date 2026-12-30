import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { graphemeClipper } from '../shared/text-segments.js';
import { atPath, boundedText, kindOf, members, previewPrefix } from './json.js';

const titleNames = ['title', 'name', 'label', 'subject', 'question', 'prompt', 'summary', 'city', 'service', 'description', 'text', 'message', 'id',
  '标题', '名称', '主题', '问题', '行程名称', '地点', '城市'];
const detailNames = ['city', 'category', 'status', 'date', 'type', 'region', '城市', '分类', '状态', '日期', '类型', '地区'];
const messageLimit = 12_000;
const partLimit = 64;
const callLimit = 16;
const argumentLimit = 4_000;
const chatRoles = new Set(['system', 'developer', 'user', 'assistant', 'tool', 'function', 'human']);

function headline(value) {
  if (kindOf(value) === 'number') return String(value).slice(0, 96);
  if (typeof value !== 'string') return '';
  const text = previewPrefix(value, 180).trim().replace(/\s+/g, ' ');
  if (!text || /^\s*[<[{]/.test(text)) return '';
  return text.length > 96 ? previewPrefix(text, 95) + '…' : text;
}

function partType(part) {
  const type = atPath(part, ['type']);
  return typeof type === 'string' ? type : '';
}

function partText(part, type) {
  if (typeof part === 'string') return part;
  if (type === 'refusal') return atPath(part, ['refusal']);
  if (type && /^(?:input_|output_)?(?:image|audio|video|file)(?:_url|_file)?$/.test(type)) return undefined;
  return atPath(part, ['text']) ?? atPath(part, ['content']);
}

function projectContent(content, limit) {
  if (typeof content === 'string') return { text: previewPrefix(content, limit), truncated: content.length > limit };
  if (!Array.isArray(content)) return { text: '', truncated: false };
  let text = '';
  let truncated = content.length > partLimit;
  let textFull = false;
  const parts = [];
  for (const part of content.slice(0, partLimit)) {
    const type = partType(part);
    const value = partText(part, type);
    if (typeof value !== 'string') {
      // A clipped custom name must never look like a built-in media type.
      parts.push({ type: type.length > 160 ? previewPrefix(type, 159) + '…' : type });
      continue;
    }
    if (!value) continue;
    const separator = text ? '\n' : '';
    const room = limit - text.length - separator.length;
    if (value.length > room) truncated = true;
    // A partial character can leave spare units. Never fill them from a
    // later text part or insert a separator for a part that did not fit.
    if (textFull || room <= 0) continue;
    textFull = value.length > room;
    const preview = previewPrefix(value, room);
    if (!preview) continue;
    text += separator + preview;
    const previous = parts.at(-1);
    if (previous?.text !== undefined) previous.text += '\n' + preview;
    else parts.push({ text: preview });
  }
  return { text, truncated, ...(parts.some((part) => part.type !== undefined) ? { parts } : {}) };
}

function message(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const envelope = atPath(value, ['message']);
  const wrappedRole = atPath(envelope, ['role']) ?? atPath(envelope, ['from']);
  const candidate = typeof wrappedRole === 'string' ? envelope : value;
  const role = atPath(candidate, ['role']) ?? atPath(candidate, ['from']);
  if (typeof role !== 'string' || !role.trim()) return null;
  return { role, candidate,
    content: atPath(candidate, ['content']) ?? atPath(candidate, ['value']) };
}

function standaloneMessage(value) {
  const item = message(value);
  if (!item) return false;
  const { candidate, content, role } = item;
  return atPath(candidate, ['content']) !== undefined || typeof content === 'string' || Array.isArray(content) ||
    Array.isArray(atPath(candidate, ['tool_calls'])) || atPath(candidate, ['function_call']) != null ||
    atPath(candidate, ['tool_call_id']) != null || chatRoles.has(role) && (candidate !== value || members(candidate).count === 1);
}

export function conversation(value) {
  if (Array.isArray(value)) return value.some(standaloneMessage) ? value : null;
  const source = atPath(value, ['messages']) ?? atPath(value, ['conversation']);
  if (Array.isArray(source) && source.length) return source;
  return standaloneMessage(value) ? [value] : null;
}

export function readingSummary(value) {
  const feed = conversation(value);
  let title;
  let titleField;
  for (const name of titleNames) {
    title = headline(atPath(value, [name]));
    if (title) { titleField = name; break; }
  }
  if (!title && feed) {
    const recent = feed.slice(0, 8).map(message).filter(Boolean);
    const first = recent.find(({ role }) => role === 'user' || role === 'human') ?? recent[0];
    title = headline(projectContent(first?.content, 180).text);
  }
  if (!title) {
    const direct = headline(value);
    const children = members(value);
    title = direct || Array.from({ length: Math.min(children.count, 12) }, (_, index) => headline(value[children.key(index)]))
      .find(Boolean) || undefined;
  }
  const details = [...new Set(detailNames.map((name) => headline(atPath(value, [name]))).filter((text) => text && text !== title))].slice(0, 2);
  return { title, details, messages: feed?.length ?? 0, ...(titleField === 'id' ? { titleField } : {}) };
}

function stringPreview(value) {
  return typeof value === 'string' && value ? previewPrefix(value, 160) || '…' : undefined;
}

function toolCalls(candidate) {
  const calls = atPath(candidate, ['tool_calls']);
  return Array.isArray(calls) ? calls : [];
}

function toolFunction(call) {
  return atPath(call, ['function']) ?? atPath(call, ['custom']) ?? call;
}

function toolPreview(call) {
  const fn = toolFunction(call);
  const input = atPath(fn, ['arguments']) ?? atPath(fn, ['input']);
  const args = typeof input === 'string' ? previewPrefix(input, argumentLimit) :
    input === undefined ? undefined : boundedText(input, argumentLimit, 2);
  return { id: stringPreview(atPath(call, ['id'])), name: stringPreview(atPath(fn, ['name'])), args,
    truncated: args === null || typeof input === 'string' && input.length > argumentLimit };
}

function linkToolResults(feed, results) {
  if (!results.length) return;
  const names = new Map(results.map(({ id }) => [id, undefined]));
  let next = 0;
  for (let index = 0; index <= results.at(-1).index; index++) {
    const candidate = message(feed[index])?.candidate;
    const result = results[next];
    if (result.index === index) {
      result.preview.name ??= names.get(result.id);
      next++;
    }
    for (const call of toolCalls(candidate)) {
      const id = atPath(call, ['id']);
      if (names.has(id)) names.set(id, stringPreview(atPath(toolFunction(call), ['name'])));
    }
  }
}

// Keep display text out of identity comparisons. Long roles need a stable,
// bounded key across worker messages, restored views and reordered records.
function roleOption(role) {
  if (role.length <= 60) return role;
  const key = sha256.create();
  // JSON escaping preserves lone surrogates. Bound temporary strings even for
  // a very large field and always use the same chunk boundaries.
  for (let at = 0; at < role.length; at += 8192) {
    key.update(utf8ToBytes(JSON.stringify(role.slice(at, at + 8192))));
  }
  const tail = role.length > 2048 ? '' : role.slice(graphemeClipper()(role, role.length - 18, 'right'));
  return { id: bytesToHex(key.digest()), label: previewPrefix(role, 59 - tail.length) + '…' + tail };
}

export function transcriptPage(feed, offset, limit, role) {
  if (!feed) return { total: 0, rows: [], roles: [], unrecognized: 0 };
  let total = 0;
  let unrecognized = 0;
  const roles = new Map();
  const rows = [];
  const results = [];
  for (let index = 0; index < feed.length; index++) {
    const item = message(feed[index]);
    if (!item) { unrecognized++; continue; }
    let option = roles.get(item.role);
    if (!option && roles.size < 32) {
      option = roleOption(item.role);
      roles.set(item.role, option);
    }
    if (role && typeof role === 'string' && role !== item.role) continue;
    if (role && typeof role === 'object') {
      option ??= roleOption(item.role);
      if (typeof option === 'string' || role.id !== option.id) continue;
    }
    const position = total++;
    if (position < offset || rows.length >= limit) continue;
    const { candidate, content } = item;
    const projected = projectContent(content, messageLimit);
    const legacy = atPath(candidate, ['function_call']);
    const calls = toolCalls(candidate);
    const tools = calls.slice(0, callLimit).map(toolPreview);
    if (legacy != null) tools.push(toolPreview(legacy));
    const id = atPath(candidate, ['tool_call_id']);
    const name = stringPreview(atPath(candidate, ['name']));
    const hasResultId = typeof id === 'string' && id.length > 0;
    const result = hasResultId || name && (item.role === 'function' || item.role === 'tool') ?
      { id: stringPreview(id), name } : null;
    if (hasResultId) results.push({ id, index, preview: result });
    rows.push({ index, role: previewPrefix(item.role, 60) || '…', ...projected,
      ...(item.role.length > 60 ? { roleOption: option ?? roleOption(item.role) } : {}),
      truncated: projected.truncated || calls.length > callLimit || tools.some(({ truncated }) => truncated),
      ...(tools.length ? { tools } : {}), ...(result ? { result } : {}) });
  }
  linkToolResults(feed, results);
  return { total, rows, roles: [...roles.values()], unrecognized };
}
