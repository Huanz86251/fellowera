export const plantUmlAccept = '.puml,.plantuml';
export const plantUmlFile = (name) => /\.(?:puml|plantuml)$/i.test(name);
export const plantUmlFence = /^(~{3}|\x60{3})(?:plantuml|puml)[ \t]*$/i;

export function isPlantUmlText(source) {
  const trimmed = source.trimStart();
  const firstBreak = trimmed.search(/[\r\n]/);
  const start = firstBreak >= 0 && plantUmlFence.test(trimmed.slice(0, firstBreak)) ?
    trimmed.slice(firstBreak + 1).trimStart() : trimmed;
  return /^@startuml(?:\s|$)/i.test(start);
}
