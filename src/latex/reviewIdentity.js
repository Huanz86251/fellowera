import { proposalAuthorship, proposalDisplayName } from './accountAiTasks.js';

const writerColors = ['#F07A7A', '#6FA8FF', '#B48CFF', '#4FD1C5', '#F5A15B', '#F282C4'];
const isolateName = (value) => '\u2068' + value + '\u2069';

export function aiReviewHostColor(hostConnectionNumber) {
  return Number.isSafeInteger(hostConnectionNumber) && hostConnectionNumber > 0
    ? writerColors[(hostConnectionNumber - 1) % writerColors.length] : undefined;
}

export function authoredReviewColor({ memberId, kind, client } = {}) {
  if (!memberId || !client) return undefined;
  let hash = 2_166_136_261;
  for (const character of JSON.stringify([memberId, kind, client.normalize('NFC')])) {
    hash = Math.imul(hash ^ character.codePointAt(0), 16_777_619) >>> 0;
  }
  // Keep the tints distinct on white paper and dark panels. The identity
  // seed stays the same across rooms, task numbers and reconnects.
  const hues = [340, 168, 212, 23, 271, 185, 322, 150, 244, 8, 197, 292];
  const base = hues[hash % hues.length];
  const hue = base + ((hash >>> 13) % 13) - 6;
  const saturation = 67 + (hash >>> 9) % 12;
  const lightness = (base >= 150 && base < 200 ? 44 : 59) + (hash >>> 17) % 6;
  return `hsl(${hue} ${saturation}% ${lightness}%)`;
}

export function authoredReviewClientParts({ author, client, kind }, t) {
  const names = { '{author}': author || t('项目成员', 'Project member'), '{client}': client };
  const wording = kind === 'personal'
    ? t('{author}的个人访问令牌「{client}」', '{author}’s personal access token “{client}”')
    : t('{author}的 {client}', '{author}’s {client}');
  return wording.split(/(\{author\}|\{client\})/u).map((part) => Object.hasOwn(names, part)
    ? { text: names[part], name: true } : { text: part });
}

export function legacyReviewReplyPreview(body, actor) {
  if (actor?.kind !== 'ai' || actor.mcpClient?.kind !== 'oauth') return body;
  const client = proposalDisplayName(actor.mcpClient.name);
  const prefix = /^(ChatGPT|Codex|Claude) (?:第[一二三四五六七八九十\d]{1,3}轮｜|Round [1-9]\d{0,2} \|)/u.exec(body);
  if (!prefix || (prefix[1] !== client && !(client === 'ChatGPT' && prefix[0] === 'Codex 第一轮｜'))) return body;
  return body.slice(prefix[0].length).trimStart() || body;
}

// Only the verified review feed attaches a suggestion author to the original thread.
export function reviewDisplayActor(actor, suggestionActor) {
  return actor.kind === 'ai' && suggestionActor?.kind === 'ai' && suggestionActor.mcpClient ? suggestionActor : actor;
}

export function sourceReviewAttribution(actor, suggestionActor, t) {
  if (actor.kind !== 'ai') {
    let colorIndex = 0;
    for (const character of actor.id) colorIndex = (Math.imul(colorIndex, 31) + character.charCodeAt(0)) >>> 0;
    const label = actor.guest ? t('访客', 'Guest') : proposalDisplayName(actor.displayName) || t('项目成员', 'Project member');
    return { label: isolateName(label), color: writerColors[colorIndex % writerColors.length] };
  }

  const writer = reviewDisplayActor(actor, suggestionActor);
  const authorship = proposalAuthorship({ submittedBy: writer, mcpClient: writer.mcpClient });
  const label = authorship ? authoredReviewClientParts(authorship, t)
    .map(({ text, name }) => name ? isolateName(text) : text).join('') : isolateName('FellowEra AI');
  return { label, assistant: true, color: authorship ? authoredReviewColor(authorship) : undefined };
}
