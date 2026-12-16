let fixture;

export function initialize(options) {
  fixture = options;
}

export function resolve(specifier, context, nextResolve) {
  if (context.parentURL === fixture.archive && specifier === './project.js') {
    return nextResolve(fixture.project, context);
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (url !== fixture.project) return result;
  const source = Buffer.from(result.source).toString('utf8');
  const declaration = /^export const projectByteLimit = .+;$/m;
  if (!declaration.test(source)) throw new Error('The project size declaration moved.');
  return { ...result, source: source.replace(declaration, 'export const projectByteLimit = ' + fixture.bytes + ';') };
}
