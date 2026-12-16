import { createHash } from 'node:crypto';
import * as Y from 'yjs';
import { z } from 'zod/v4';
import { formatProjectEncodingError, openProjectArchive } from '../src/latex/archive.js';
import { engines, fileSize, projectFileLimit, putProject, texFile, textByteLimit, validateFiles } from '../src/latex/project.js';
import { privateAssetMaxBytes } from '../src/latex/privateAssetReference.js';
import { importedProjectEngine } from '../src/latex/projectImport.js';
import { publicFontVersion, publicFontVersions } from '../src/latex/publicFont.js';
import { typesettingFingerprint } from '../src/latex/reviewExchange.js';
import { findTemplate, templateProject, templates } from '../src/latex/templates.js';
import { projectTitle } from './latex-cloud-store.mjs';
import {
  maxMcpWorkspaceInputBytes, mcpProjectBase64Input, mcpProjectFileInput, mcpProjectPathInput,
  readMcpProjectBase64, readMcpProjectFile, readMcpProjectFilePath,
} from './latex-account-mcp-project-files.mjs';

export { maxMcpWorkspaceInputBytes };

const projectEngineInput = z.enum(engines);
const projectSourceSettings = {
  folders: z.array(mcpProjectPathInput).max(projectFileLimit).optional(),
  publicFont: z.enum(publicFontVersions).optional().describe('Known managed font reference from the project sources.'),
  regenerateBibliography: z.boolean().optional(),
};
export const mcpProjectTemplateInput = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('builtin'), id: z.string().min(1).max(80).describe('Exact template ID from list_templates.') }),
  z.strictObject({ kind: z.literal('files'), main: mcpProjectPathInput.describe('Exact path of the main .tex file.'), engine: projectEngineInput,
    files: z.array(mcpProjectFileInput).min(1).max(projectFileLimit), ...projectSourceSettings }),
  z.strictObject({ kind: z.literal('zip'), base64: mcpProjectBase64Input.min(1),
    main: mcpProjectPathInput.describe('Exact path of the main .tex file after any outer ZIP folder is removed.').optional(),
    engine: projectEngineInput.optional() }),
]);

export const mcpProjectCreationInput = z.strictObject({
  operationId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u),
  title: z.string().trim().min(1).max(120),
  template: mcpProjectTemplateInput.optional(),
});

const importFileMetadata = { path: mcpProjectPathInput, sha256: z.string().regex(/^[a-f0-9]{64}$/u) };
const importFileInput = z.discriminatedUnion('kind', [
  z.strictObject({ ...importFileMetadata, kind: z.literal('text'), bytes: z.int().nonnegative().max(textByteLimit) }),
  z.strictObject({ ...importFileMetadata, kind: z.literal('asset'), bytes: z.int().positive().max(privateAssetMaxBytes) }),
]);
export const mcpProjectImportPreparationInput = z.strictObject({
  operationId: mcpProjectCreationInput.shape.operationId,
  manifest: z.strictObject({
    title: mcpProjectCreationInput.shape.title,
    main: mcpProjectPathInput.describe('Exact path of the main .tex document.'),
    engine: projectEngineInput,
    files: z.array(importFileInput).min(2).max(projectFileLimit),
    ...projectSourceSettings,
  }),
});

const stagedTemplateInput = z.strictObject({
  kind: z.literal('staged-files'),
  stageId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u).describe('The stage ID from prepare_project_import.'),
  texts: z.array(z.strictObject({ path: mcpProjectPathInput, text: z.string().max(textByteLimit) })).min(1).max(projectFileLimit)
    .describe('Exact text of every text entry in the approved manifest. Upload binary attachments separately.'),
});

export const mcpProjectCreationWithImportInput = mcpProjectCreationInput.extend({
  title: mcpProjectCreationInput.shape.title.optional().describe('Required for ordinary creation. Omit for staged-files, whose title is in the manifest.'),
  template: z.discriminatedUnion('kind', [...mcpProjectTemplateInput.options, stagedTemplateInput]).optional(),
}).superRefine((input, context) => {
  if (input.template?.kind === 'staged-files') {
    if (Object.hasOwn(input, 'title')) context.addIssue({ code: 'custom', path: ['title'], message: 'Use the title from the staged manifest.' });
  } else if (input.title === undefined) {
    context.addIssue({ code: 'custom', path: ['title'], message: 'Provide a project title.' });
  }
});

function fail(code, message, details) {
  throw Object.assign(new Error(message), { code, ...details });
}

const browserTemplateReason = 'This template has assets that cannot be included in a cloud project yet. Open it in the FellowEra web workbench to create a local project.';

function hasUnsupportedAssets(entry) {
  const profile = publicFontVersion(entry.publicFont);
  if (entry.publicFont !== undefined && !profile) return true;
  return (entry.assets ?? []).some(({ path, filename }) =>
    !profile?.assets.some(asset => asset.path === path && asset.source.endsWith('/' + filename)));
}

export function listMcpProjectTemplates() {
  return { templates: templates.map(entry => {
    const { id, title, detail, category, assets, publicFont } = entry;
    const { main, engine, files } = templateProject(id);
    const listedAssets = [...(assets ?? []), ...(publicFontVersion(publicFont)?.assets ?? [])];
    const canCreate = !hasUnsupportedAssets(entry);
    return { id, name: title[1], description: detail[1], category, engine, main,
      files: [...new Set([...Object.keys(files), ...listedAssets.map(({ path }) => path)])].sort(),
      canCreate, ...(!canCreate && { reason: browserTemplateReason }) };
  }) };
}

function readBuiltinTemplate(id, title) {
  const entry = findTemplate(id);
  if (!entry) fail('invalid-project-template', 'Choose an existing built-in template ID from list_templates.');
  if (hasUnsupportedAssets(entry)) fail('project-template-too-large', browserTemplateReason);
  return templateProject(id, title);
}

function readTemplateFiles(template, maxBytes) {
  const files = Object.create(null);
  let bytes = 0;
  for (const file of template.files) {
    if (Object.hasOwn(files, file.path)) fail('project-template-input', 'Duplicate template file ' + JSON.stringify(file.path) + '.');
    const value = readMcpProjectFile(file, { maxBytes });
    bytes += fileSize(value);
    if (bytes > maxBytes) fail('project-template-too-large', 'The template exceeds the ' + maxBytes + ' byte limit.');
    files[file.path] = value;
  }
  const { main, engine, folders, publicFont, regenerateBibliography } = template;
  return { files, main, engine, folders, publicFont, regenerateBibliography };
}

async function readTemplateArchive(template, maxBytes) {
  const bytes = readMcpProjectBase64(template.base64, { maxBytes, label: 'the template ZIP' });
  let archive;
  try {
    archive = await openProjectArchive(new File([bytes], 'template.zip'), {
      includeChoice: true, maxExpandedBytes: maxBytes, restorePublicFonts: true,
    });
  } catch (error) {
    const encoding = formatProjectEncodingError(error, (_, english, { path }) => english.replace('{path}', JSON.stringify(path)));
    const message = encoding ?? (typeof error?.message === 'string' && error.message.length <= 512 && !/[\p{Cc}]/u.test(error.message)
      ? error.message : 'Use an unencrypted ZIP with project-relative .tex sources.');
    fail(error?.code === 'project-archive-expanded-limit' ? 'project-template-too-large' : 'project-template-input',
      'Cannot import the template ZIP. ' + message);
  }
  const { files, folders, choice, publicFont, regenerateBibliography } = archive;
  const main = template.main ?? choice.main;
  if (main === undefined) {
    fail('project-template-main-required', 'Choose the main document by supplying its exact project-relative .tex path as template.main.',
      { mainCandidates: choice.paths.slice(0, 12) });
  }
  const engine = template.engine ?? (main === archive.main ? archive.engine : undefined);
  return { files, folders, main, engine, publicFont, regenerateBibliography };
}

function encodeProjectSource(project, maxBytes) {
  const { files, folders, main } = project;
  for (const path of Object.keys(files)) readMcpProjectFilePath(path);
  for (const path of folders ?? []) readMcpProjectFilePath(path);
  readMcpProjectFilePath(main);
  if (!texFile(main) || !Object.hasOwn(files, main) || typeof files[main] !== 'string') {
    fail('project-template-input', 'Choose an existing .tex file from the template as its main document.');
  }
  try { validateFiles(files, folders); }
  catch (error) { fail('project-template-input', error.message); }
  project.engine ??= importedProjectEngine(files, main);

  const doc = new Y.Doc();
  let source;
  try {
    putProject(doc, project);
    source = Y.encodeStateAsUpdate(doc);
  } finally { doc.destroy(); }
  if (source.byteLength > maxBytes) fail('project-template-too-large', 'The initial saved project exceeds the ' + maxBytes + ' byte limit.');
  return source;
}

export async function prepareMcpProjectCreation(args, { maxBytes = maxMcpWorkspaceInputBytes } = {}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > maxMcpWorkspaceInputBytes) {
    throw new TypeError('Invalid MCP project creation byte limit.');
  }
  const parsed = mcpProjectCreationInput.safeParse(args);
  const title = parsed.success && projectTitle(parsed.data.title);
  if (!title) fail('project-create-input', 'Supply a project title and an operation ID. A template may be a built-in ID, a file list, or a Base64 ZIP.');
  const { operationId, template } = parsed.data;
  const creation = { operationId, input: { title } };
  if (!template) return creation;

  if (template.kind === 'builtin') {
    // Hold the exact selection across catalog updates. The store checks for a prior receipt before building.
    const sourceIdentity = createHash('sha256').update(JSON.stringify(['builtin', template.id])).digest('hex');
    return { ...creation, sourceIdentity, buildSource: () => encodeProjectSource(readBuiltinTemplate(template.id, title), maxBytes) };
  }

  const imported = template.kind === 'files' ? readTemplateFiles(template, maxBytes) : await readTemplateArchive(template, maxBytes);
  const project = { title, ...imported };
  const source = encodeProjectSource(project, maxBytes);
  // Yjs assigns a new client ID for each build. Use the imported contents for retry identity.
  const sourceIdentity = createHash('sha256').update(JSON.stringify([
    await typesettingFingerprint(project), [...(project.folders ?? [])].sort(),
  ])).digest('hex');
  return { ...creation, source, sourceIdentity };
}
