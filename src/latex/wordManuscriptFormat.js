export const wordManuscriptLimit = 24 * 1024 * 1024;
export const isWordManuscript = (name) => /\.docx$/i.test(name);

export function wordTableRows({ c: [, , , [, header], bodies, [, footer]] }) {
  return [...header, ...bodies.flatMap(([, , head, body]) => [...head, ...body]), ...footer];
}
