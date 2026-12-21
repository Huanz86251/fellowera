import { officeHeaders } from './office-runtime.mjs';
import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';
import { constants as brotli, createBrotliCompress, createGzip } from 'node:zlib';
import { decodeHTMLAttribute } from 'entities';
import { notFoundPage } from './not-found-page.mjs';
import { learningPaths } from '../src/latex/lesson-slugs.js';
import { publicInfoPaths } from '../src/app/privacy-policy.js';
import { toolPages } from '../src/app/tool-pages.js';
import { publicLatexPath, toolHref, webLocales } from '../src/app/web-locales.js';
import { busyTexStaticPath, busyTexStaticPin, busyTexWasmPin, runtimeRelease } from '../src/latex/runtime-config.js';
import { isBusyTexWasm, isPublicRuntimePath, latexPilotRuntimePath, runtimeBrotliPath, runtimeRateWindow,
  runtimeRequestLimit, validRuntimeBrotli } from './cloudflare-worker.mjs';
import { runtimePublicFontAssets } from './latex-public-fonts.mjs';

const maxAssetSize = 25 * 1024 * 1024;
const maxAssetCount = 20_000;
const maxWorkerFirstPaths = 100;
const assetRedirects = '/ /index.html 200\n/latex/ /latex/index.html 200\n/latex /latex/ 308\n';
const publicAliases = '/index.html / 301\n/en.html / 301\n/latex/index.html /latex/ 301\n';
const publicEntries = webLocales.flatMap(({ id }) => [
  [toolHref(null, id).slice(1), 'home', id],
  ['/' + publicLatexPath(id), 'latex-editor', id],
  ...Object.keys(toolPages).map(tool => [toolHref(tool, id).slice(1), tool, id]),
]);
const retiredPdfReviewRoutes = webLocales.map(({ id }) =>
  toolHref('document-evidence-review', id).slice(1) + ' ' + toolHref('pdf-viewer', id).slice(1) + ' 301\n').join('');
const infoFiles = new Map([...publicInfoPaths, ...learningPaths].map(path => [path + 'index.html', '/' + path]));
const challengeFile = '.well-known/openai-apps-challenge';
function infoRedirects(files) {
  return [...infoFiles].filter(([file]) => files.has(file)).map(([file, route]) =>
    route + ' /' + file + ' 200\n' + route.slice(0, -1) + ' ' + route + ' 308\n/' + file + ' ' + route + ' 308\n').join('');
}
const deliveryHeaders = '/*\n' +
  "  Content-Security-Policy: frame-ancestors 'none'\n" +
  '  X-Frame-Options: DENY\n' +
  '  X-Content-Type-Options: nosniff\n' +
  '  Referrer-Policy: strict-origin-when-cross-origin\n' +
  '  Permissions-Policy: geolocation=(), microphone=(), payment=(), usb=()\n';
const revalidatedRoutes = ['/', '/latex/', '/*.html', '/latex/sw.js', '/version.json'];
const fingerprintDirectories = ['assets/', 'latex/runtime/workers/', 'latex-pilot/runtime/workers/'];
const pilotEntryRedirects = '/latex-pilot/ /latex-pilot/index.html 200\n/latex-pilot /latex-pilot/ 308\n/latex-pilot/index.html /latex-pilot/ 308\n';
const pilotEntryHeaders = '/latex-pilot/\n  X-Robots-Tag: noindex\n  Cache-Control: private, no-store, no-transform\n' +
  '  Referrer-Policy: no-referrer\n/latex-pilot/version.json\n  X-Robots-Tag: noindex\n  Cache-Control: private, no-store\n';
const viteFingerprint = /^(?:assets\/[\w.-]+-[\w-]{8}\.(?:js|css|wasm(?:\.gz)?|woff2?|ttf)|latex\/runtime\/workers\/[\w.-]+\.worker-[\w-]{8}\.js)$/u;
const versionedStaticPath = (path) => viteFingerprint.test(path) || runtimePublicFontAssets.has(path) || busyTexStaticPath.test(path);
const busyTexPublishPath = `latex/runtime/releases/${runtimeRelease}/${busyTexWasmPin.path}`;
const versionedCompiler = /^(?:latex|latex-pilot)\/runtime\/releases\/tl\d{4}-[a-f0-9]+\/strata-compiler-v[1-9]\d*\.js$/u;
const customDomainName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const unavailableLink = new Set(['EXDEV', 'EMLINK', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM']);

export const fellowEraApex = 'fellowera.com';
export const fellowEraApexWorker = 'strata-public-apex';

export function publicLatexPolicy(html) {
  const tags = [...html.matchAll(/<meta name="strata-collaboration" content="([^"]+)">/gu)];
  const policy = tags[0]?.[1];
  return tags.length === 1 && ['local-only', 'account-enabled'].includes(policy) ? policy : null;
}

export function publicLatexAccountApi(latex, pages, hostname) {
  function connectSources(html) {
    const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/u.exec(html)?.[1];
    return decodeHTMLAttribute(policy ?? '').split(';').map(directive => directive.trim())
      .find(directive => directive.startsWith('connect-src '))?.split(/\s+/u).slice(1) ?? [];
  }
  const latexSources = connectSources(latex);
  const sockets = latexSources.filter(source => source.startsWith('wss:'));
  const api = sockets.length === 1 ? sockets[0].replace(/^wss:/u, 'https:') : null;
  const origin = api && URL.parse(api);
  if (!origin || origin.origin !== api || !latexSources.includes(api) ||
      (hostname === fellowEraApex && api !== 'https://api.' + fellowEraApex) ||
      pages.some(page => {
        const sources = connectSources(page);
        return !sources.includes(api) || sources.some(source => source.startsWith('wss:'));
      })) {
    throw new Error('The staged account API must match the public tool and LaTeX connection policies.');
  }
  return api;
}

export function fellowEraApexDiscovery(editor, sitemap, robots) {
  const origin = 'https://' + fellowEraApex;
  const sitemapUrls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((match) => match[1]);
  const latexUrl = origin + '/latex/';
  if (!editor.includes(`<link rel="canonical" href="${latexUrl}">`) ||
      !sitemapUrls.includes(origin + '/') || !sitemapUrls.includes(latexUrl) ||
      sitemapUrls.some((url) => !url.startsWith(origin + '/') || /^\/latex-pilot(?:[/?#]|$)/u.test(url.slice(origin.length))) ||
      !robots.includes(`Sitemap: ${origin}/sitemap.xml`)) {
    throw new Error('The apex sitemap, editor canonical and crawler policy must cover the public workbench.');
  }
  return sitemapUrls;
}

export const siteRecoveryFiles = ['site-recovery.html', 'site-recovery-ui.js', 'site-recovery-cache.js', 'site-recovery-clear.txt'];

export function siteRecoveryHeaders(files) {
  const present = siteRecoveryFiles.filter((file) => files.has(file));
  if (!present.length) return '';
  if (present.length !== siteRecoveryFiles.length) throw new Error('The site recovery entry is missing a required static file.');
  return '/site-recovery.html\n  X-Robots-Tag: noindex\n  Referrer-Policy: no-referrer\n' +
    '/site-recovery-ui.js\n  Cache-Control: public, max-age=0, must-revalidate\n' +
    '/site-recovery-cache.js\n  Cache-Control: public, max-age=0, must-revalidate\n' +
    '/site-recovery-clear.txt\n  Cache-Control: private, no-store\n  Clear-Site-Data: "cache"\n';
}

function assetHeaders(files, pilot, customDomain) {
  const routes = [...revalidatedRoutes, ...[...infoFiles].filter(([file]) => files.has(file)).map(([, route]) => route)];
  const challenge = files.has(challengeFile) ? '/' + challengeFile +
    '\n  Content-Type: text/plain; charset=utf-8\n  Cache-Control: no-store, no-transform\n  X-Robots-Tag: noindex\n' : '';
  // The apex disables Web Analytics auto-injection at the account level.
  // Allow edge compression for its public pages. Keep other deployments
  // and byte-sensitive files such as the service worker unchanged.
  const revalidated = routes.map((path) => {
    const compressible = customDomain === fellowEraApex &&
      (path.endsWith('/') || path.endsWith('.html') || path === '/version.json');
    return path + '\n  Cache-Control: public, max-age=0, must-revalidate' +
      (compressible ? '' : ', no-transform') + '\n';
  }).join('');
  const immutableCache = (route) => '/' + route + '\n  Cache-Control: public, max-age=31536000, immutable' +
    (customDomain === fellowEraApex && route === 'assets/*' ? '' : ', no-transform') + '\n';
  const immutable = fingerprintDirectories.flatMap((directory) => {
    const paths = [...files.keys()].filter((path) => path.startsWith(directory));
    // Cloudflare limits the number of header rules. Cache a directory only when every asset in it is versioned.
    if (!paths.length || paths.some((path) => !viteFingerprint.test(path.replace(/^latex-pilot\//u, 'latex/')))) return [];
    return immutableCache(directory + '*');
  }).join('');
  const fonts = [...runtimePublicFontAssets.keys()].filter((path) => files.has(path)).map(immutableCache).join('');
  const sidecars = [...files.values()].filter(({ path }) => busyTexStaticPath.test(path)).map(({ path, size }) =>
    immutableCache(path) + '  Content-Type: application/octet-stream\n  X-Strata-Encoded-Length: ' + size + '\n').join('');
  const transport = customDomain === fellowEraApex ? '  Strict-Transport-Security: max-age=31536000\n' : '';
  // Keep the lesson as the search result. The standalone output is still public.
  const examples = learningPaths.slice(1).map(path => path + 'example.pdf').filter(path => files.has(path))
    .map(path => '/' + path + '\n  X-Robots-Tag: noindex\n').join('');
  const office = files.has('office-to-pdf-en.html') ? officeHeaders : '';
  return deliveryHeaders + transport + office + challenge + revalidated + immutable + fonts + sidecars + examples +
    (pilot ? pilotEntryHeaders : '') + siteRecoveryHeaders(files);
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

function fileVersion({ dev, ino, size, mtimeNs, ctimeNs }) {
  return ino > 0n ? [dev, ino, size, mtimeNs, ctimeNs].join(':') : null;
}

export function staticAssetHash(asset, hashes) {
  const key = asset.version ?? asset;
  if (!hashes.has(key)) hashes.set(key, sha256(asset.file));
  return hashes.get(key);
}

export async function sameStaticAsset(left, right, hashes) {
  return left.size === right.size && ((left.version !== null && left.version === right.version) ||
    await staticAssetHash(left, hashes) === await staticAssetHash(right, hashes));
}

function keepRuntime(entries, entry) {
  if (!isPublicRuntimePath(entry.path) || !Number.isSafeInteger(entry.bytes) || entry.bytes <= maxAssetSize ||
    !/^[a-f0-9]{64}$/.test(entry.sha256) || !validRuntimeBrotli(entry)) throw new Error('Invalid public runtime object: ' + entry.path);
  const previous = entries.get(entry.path);
  if (previous && (previous.sha256 !== entry.sha256 || previous.bytes !== entry.bytes)) {
    throw new Error('An immutable runtime URL changed bytes: ' + entry.path);
  }
  entries.set(entry.path, previous?.brotli && !entry.brotli ? { ...entry, brotli: previous.brotli } : entry);
}

async function stageRuntimeBrotli(root, file, { path, bytes, sha256: originalHash }) {
  const temporary = file + '.br';
  await pipeline(createReadStream(file), createBrotliCompress({
    params: { [brotli.BROTLI_PARAM_QUALITY]: 6, [brotli.BROTLI_PARAM_SIZE_HINT]: bytes },
  }), createWriteStream(temporary, { flags: 'wx' }));
  const { size } = await stat(temporary);
  const record = { path, bytes, sha256: originalHash };
  if (size >= bytes) {
    await rm(temporary);
    return record;
  }
  const compressed = { bytes: size, sha256: await sha256(temporary) };
  await rename(temporary, join(root, runtimeBrotliPath(path, compressed.sha256)));
  return { ...record, brotli: compressed };
}

async function stageBusyTexGzip(target) {
  const temporary = join(target, 'busytex-static.gz.tmp');
  await pipeline(createReadStream(join(target, 'r2', busyTexPublishPath)),
    createGzip({ level: 6 }), createWriteStream(temporary, { flags: 'wx' }));
  if ((await stat(temporary)).size !== busyTexStaticPin.bytes || await sha256(temporary) !== busyTexStaticPin.sha256) {
    // A different compressor build can still publish the unchanged canonical runtime.
    await rm(temporary);
    return false;
  }
  const destination = join(target, 'assets', busyTexStaticPin.path);
  await mkdir(dirname(destination), { recursive: true });
  await rename(temporary, destination);
  return true;
}

export async function copyReleaseAsset(source, target, share = false) {
  await mkdir(dirname(target), { recursive: true });
  if (share) {
    try { await link(source, target); return; }
    catch (error) { if (!unavailableLink.has(error.code)) throw error; }
  }
  await copyFile(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
}

async function previousViteInventory(stage, bundle, retainedStaticFiles) {
  const inventory = join(stage, 'static-assets.json');
  try {
    if (!(await lstat(inventory)).isFile()) throw new Error('Previous static inventory must be a regular file.');
    const bytes = await readFile(inventory);
    const { paths } = JSON.parse(bytes);
    if (!Array.isArray(paths) || paths.length !== new Set(paths).size ||
        paths.some((path) => typeof path !== 'string' || !versionedStaticPath(path))) {
      throw new Error('Previous static inventory contains invalid versioned asset paths.');
    }
    return { paths, inventorySha256: createHash('sha256').update(bytes).digest('hex') };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  // Stages made before the inventory was introduced only contain their own build.
  if (retainedStaticFiles > 0) throw new Error('The previous stage is missing the static inventory for separating earlier assets.');
  const paths = bundle ? (await readdir(bundle)).map((name) => 'assets/' + name).filter((path) => viteFingerprint.test(path)) : [];
  return { paths, inventorySha256: null };
}

export async function readStagedViteInventory(previousStage) {
  const stage = await realpath(previousStage);
  const directory = join(stage, 'assets');
  const manifest = join(stage, 'runtime-objects.json');
  if (!(await lstat(manifest)).isFile() || !(await lstat(directory)).isDirectory()) {
    throw new Error('Supply a previous Cloudflare staging directory.');
  }
  const { retainedStaticFiles } = JSON.parse(await readFile(manifest, 'utf8'));
  const bundle = join(directory, 'assets');
  const bundleInfo = await lstat(bundle).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (bundleInfo && !bundleInfo.isDirectory()) throw new Error('Previous Vite asset directory must be a directory.');
  return { stage, directory, retainedStaticFiles, ...await previousViteInventory(stage, bundleInfo ? bundle : null, retainedStaticFiles) };
}

export async function stagedViteAsset(directory, path) {
  const file = join(directory, path);
  const details = await lstat(file, { bigint: true });
  if (!details.isFile()) throw new Error('Previous Vite asset must be a regular file: ' + path);
  const size = Number(details.size);
  if (size > maxAssetSize) throw new Error('A retained static asset exceeds 25 MiB: ' + path);
  return { file, path, size, directory: 'assets', version: fileVersion(details) };
}

async function retainPreviousAssets(files, hashes, previousStage) {
  const { directory, paths } = await readStagedViteInventory(previousStage);

  for (const [path, current] of files) {
    if (!versionedCompiler.test(path)) continue;
    const asset = await stagedViteAsset(directory, path).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (asset && !await sameStaticAsset(asset, current, hashes)) {
      throw new Error('An immutable compiler worker URL changed bytes: ' + path);
    }
  }

  let retained = 0;
  for (const path of paths) {
    const asset = await stagedViteAsset(directory, path);
    const sidecarHash = busyTexStaticPath.exec(path)?.[1];
    if (sidecarHash && await staticAssetHash(asset, hashes) !== sidecarHash) {
      throw new Error('A retained BusyTeX download does not match its encoded content pin: ' + path);
    }
    const current = files.get(path);
    if (current) {
      if (!(await sameStaticAsset(asset, current, hashes))) {
        throw new Error('An immutable static asset URL changed bytes: ' + path);
      }
      continue;
    }
    files.set(path, asset);
    retained++;
  }
  return retained;
}

async function addLatexPilot(source, files, hashes, entries) {
  const entry = join(source, 'latex/index.html');
  const details = await lstat(entry, { bigint: true });
  if (!details.isFile() || details.size > maxAssetSize) throw new Error('The pilot entry must be a static HTML file.');
  const html = await readFile(entry, 'utf8');
  if (!html.includes('<meta name="strata-collaboration" content="account-preview">') ||
      !html.includes('<meta name="robots" content="noindex">') || /rel=["']canonical["']/iu.test(html)) {
    throw new Error('Supply a noindex LaTeX account-preview build for the pilot.');
  }
  const target = 'latex-pilot/index.html';
  const content = html.replace(/(site-recovery\.html\?lang=[a-z-]+&amp;from=)latex(?=")/gu, '$1pilot');
  files.set(target, { path: target, directory: 'assets', content });
  let added = 1;
  for (const member of await readdir(source, { recursive: true, withFileTypes: true })) {
    if (member.isDirectory()) continue;
    const file = join(member.parentPath, member.name);
    const path = relative(source, file).split(sep).join('/');
    const bundle = path.startsWith('assets/') || path.startsWith('latex/runtime/workers/') && viteFingerprint.test(path);
    const pilotRuntime = /^latex\/(?:runtime\/(?:releases|spelling)\/|sample\.(?:pdf|synctex)$)/u.test(path);
    const sharedResource = !bundle && /^engines\/|^latex\/runtime\/workers\/|^favicon\.svg$/u.test(path);
    if (!bundle && !pilotRuntime && !sharedResource) continue;
    if (!member.isFile() || (bundle && !viteFingerprint.test(path))) throw new Error('Unexpected pilot asset: ' + path);
    const info = await stat(file, { bigint: true });
    const asset = { file, path, size: Number(info.size), directory: 'assets', version: fileVersion(info) };
    const publicAsset = files.get(path);
    if (!bundle && !publicAsset && !entries.has(path)) throw new Error('The pilot requires a published runtime or engine asset: ' + path);
    if (publicAsset && !await sameStaticAsset(publicAsset, asset, hashes)) {
      throw new Error('The pilot requires different bytes at a shared asset URL: ' + path);
    }
    if (entries.has(path)) {
      const object = entries.get(path);
      if (!pilotRuntime || asset.size !== object.bytes || await staticAssetHash(asset, hashes) !== object.sha256) {
        throw new Error('The pilot requires different bytes at a published runtime URL: ' + path);
      }
      continue;
    }
    if (sharedResource || bundle && publicAsset) continue;
    if (asset.size > maxAssetSize) throw new Error('The pilot asset exceeds 25 MiB: ' + path);
    const destination = pilotRuntime ? 'latex-pilot/' + path.slice('latex/'.length) : path;
    files.set(destination, { ...asset, path: destination });
    added++;
  }
  return added;
}

// Publish only the two named website proofs. Never copy an operator's input directory.
async function siteVerificationInputs(directory) {
  const names = await readdir(directory, { withFileTypes: true });
  const naver = names.filter(entry => entry.isFile() && /^naver[a-f0-9]{32}\.html$/u.test(entry.name));
  if (naver.length !== 1) throw new Error('Provide exactly one Naver verification file in the release inputs.');
  const [challenge, verification, network] = await Promise.all(
    [challengeFile, naver[0].name, 'release-test-ipv4-prefix.txt'].map(async path => {
      const file = join(directory, path);
      const info = await lstat(file);
      if (!info.isFile() || info.size > 1024) throw new Error('Invalid site verification input.');
      return readFile(file, 'utf8');
    }));
  const prefix = network.trim();
  if (!prefix.endsWith('.') || !isIPv4(prefix + '0')) throw new Error('Invalid release test IPv4 prefix.');
  if (!/^[a-zA-Z0-9_-]{43}$/u.test(challenge.trim()) ||
      verification.trim() !== 'naver-site-verification: ' + naver[0].name) {
    throw new Error('Check the public site verification files before staging.');
  }
  return { prefix, proofs: [[challengeFile, challenge], [naver[0].name, verification]] };
}

export async function prepareCloudflareRelease(input, output, bucket, priorManifests = [], {
  previousStage, previousStages = [], customDomain, shareImmutableInputs = false, latexPilotBuild, sourceRevision, releaseInputs, feedbackDatabase,
} = {}) {
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket ?? '')) throw new Error('Supply an R2 bucket name for the public TeX runtime.');
  if (sourceRevision !== undefined && (typeof sourceRevision !== 'string' || !/^[a-f0-9]{40}$/u.test(sourceRevision))) {
    throw new Error('Supply the full source commit for the release version.');
  }
  const source = await realpath(input);
  for (const entry of ['index.html', 'latex/index.html', 'robots.txt']) {
    if (!(await stat(join(source, entry))).isFile()) throw new Error('Missing compiled release entry: ' + entry);
  }
  const latexEntry = await readFile(join(source, 'latex/index.html'), 'utf8');
  const policy = publicLatexPolicy(latexEntry);
  if (!policy) {
    throw new Error('Build the public Cloudflare release with STRATA_PUBLIC_RELEASE=1 and a single public collaboration policy.');
  }
  const publicAccountApi = policy === 'account-enabled'
    ? publicLatexAccountApi(latexEntry, [await readFile(join(source, 'index.html'), 'utf8')], customDomain) : null;
  if (customDomain !== undefined) {
    if (typeof customDomain !== 'string' || customDomain.length > 253 || !customDomainName.test(customDomain)) {
      throw new Error('Supply a lowercase custom domain hostname without a scheme, wildcard or path.');
    }
    const homepage = await readFile(join(source, 'index.html'), 'utf8');
    if (!homepage.includes('<link rel="canonical" href="https://' + customDomain + '/">')) {
      throw new Error('Build with STRATA_SITE_URL matching the HTTPS custom domain at the origin root.');
    }
  }
  const pilot = latexPilotBuild !== undefined;
  const apexPilot = pilot && customDomain === fellowEraApex;
  if (feedbackDatabase !== undefined && (!apexPilot ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(feedbackDatabase))) {
    throw new Error('Use a dedicated D1 database ID on the FellowEra apex Worker.');
  }
  if (apexPilot) {
    if (sourceRevision === undefined) throw new Error('Supply the full source commit for the combined FellowEra release.');
    fellowEraApexDiscovery(latexEntry, await readFile(join(source, 'sitemap.xml'), 'utf8'), await readFile(join(source, 'robots.txt'), 'utf8'));
  }
  const pilotSource = pilot ? await realpath(latexPilotBuild) : null;
  const files = new Map();
  const entries = new Map();
  const hashes = new Map();
  for (const manifest of priorManifests) {
    const { objects } = JSON.parse(await readFile(manifest, 'utf8'));
    for (const entry of objects) keepRuntime(entries, entry);
  }
  let staticFiles = 0;
  for (const member of await readdir(source, { recursive: true, withFileTypes: true })) {
    if (member.isDirectory()) continue;
    const file = join(member.parentPath, member.name);
    const path = relative(source, file).split(sep).join('/');
    if (!member.isFile()) throw new Error('Release contains a non-regular file: ' + path);
    const foldedPath = path.toLowerCase();
    // A Git exclusion cannot prevent a local file in public/ from reaching a build.
    if (foldedPath.split('/').some(part => ['.git', '.local', '.wrangler', '.npmrc', 'release-test-ipv4-prefix.txt'].includes(part) ||
        /^\.(?:env|dev\.vars)(?:\.|$)/u.test(part) || /\.(?:p8|p12|pfx|key|jks|sqlite3?|db)(?:-(?:shm|wal|journal))?$/u.test(part))) {
      throw new Error('Remove private configuration or data files from the public build before staging.');
    }
    if (busyTexStaticPath.test(foldedPath)) throw new Error('The Cloudflare stage supplies the static BusyTeX download.');
    if (foldedPath === '_redirects') throw new Error('The public Cloudflare stage supplies its own asset redirects.');
    if (foldedPath === '_headers') throw new Error('The public Cloudflare stage supplies its own asset headers.');
    if (foldedPath === 'latex-pilot' || foldedPath.startsWith('latex-pilot/')) throw new Error('Stage the LaTeX pilot with --latex-pilot-build.');
    if (foldedPath === '404.html' && path !== foldedPath) throw new Error('Use the exact filename 404.html for the custom Cloudflare 404 page.');
    const details = await stat(file, { bigint: true });
    const size = Number(details.size);
    const large = size > maxAssetSize;
    if (large) {
      if (!isPublicRuntimePath(path)) throw new Error('An asset over 25 MiB is outside the public TeX runtime: ' + path);
      keepRuntime(entries, { path, bytes: size, sha256: await sha256(file) });
    } else {
      if (entries.has(path)) throw new Error('A static asset shadows a retained immutable URL: ' + path);
      staticFiles++;
    }
    const asset = { file, path, size, directory: large ? 'r2' : 'assets', version: fileVersion(details) };
    const font = runtimePublicFontAssets.get(path);
    if (font && (size !== font.size || await staticAssetHash(asset, hashes) !== font.sha256)) {
      throw new Error('The staged template font does not match its version pin: ' + path);
    }
    files.set(path, asset);
  }
  if (pilot) staticFiles += await addLatexPilot(pilotSource, files, hashes, entries);
  // The hosted account release must retain site verification even from a clean Git checkout.
  let releaseTestPrefix;
  if (apexPilot && policy === 'account-enabled') {
    const { prefix, proofs } = await siteVerificationInputs(releaseInputs ?? resolve('.local/fellowera-release'));
    releaseTestPrefix = prefix;
    for (const [path, content] of proofs) {
      const existing = files.get(path);
      if (existing && await readFile(existing.file, 'utf8') !== content) {
        throw new Error('A built verification file conflicts with the release inputs.');
      }
      if (!existing) staticFiles++;
      files.set(path, { path, content, directory: 'assets', size: Buffer.byteLength(content) });
    }
  }
  const paths = [...files.keys()].filter(versionedStaticPath);
  const rawBusyTex = entries.get(busyTexPublishPath);
  const staticBusyTex = files.get(busyTexPublishPath)?.directory === 'r2' &&
    rawBusyTex.bytes === busyTexWasmPin.bytes && rawBusyTex.sha256 === busyTexWasmPin.sha256;
  let retainedStaticFiles = 0;
  for (const stage of [...(previousStage ? [previousStage] : []), ...previousStages]) {
    retainedStaticFiles += await retainPreviousAssets(files, hashes, stage);
  }
  if (staticBusyTex && files.has(busyTexStaticPin.path)) {
    paths.push(busyTexStaticPin.path);
    retainedStaticFiles--;
    staticFiles++;
  }
  const needsNotFoundPage = !files.has('404.html');
  const versions = [];
  if (sourceRevision !== undefined) {
    if (!pilot || apexPilot) versions.push({ path: 'version.json', component: 'public' });
    if (pilot) versions.push({ path: 'latex-pilot/version.json', component: 'latex-pilot' });
    if (versions.some(({ path }) => files.has(path))) throw new Error('The Cloudflare stage supplies its own release version.');
  }
  staticFiles += retainedStaticFiles + Number(needsNotFoundPage) + versions.length;
  if (staticFiles > maxAssetCount) throw new Error('The static asset inventory exceeds the Cloudflare Workers Free plan limit.');
  const runtimePaths = [...entries.keys()].sort((a, b) => a.localeCompare(b)).map((path) => '/' + path);
  if (pilot) runtimePaths.push(...runtimePaths.map(latexPilotRuntimePath));
  // Only localized home pages need server-rendered ratings. Serve the
  // remaining tool and editor documents without running a Worker.
  // Send only the actual recordings through the Worker for byte-range playback.
  const videos = Object.fromEntries([...files.values()]
    .filter(({ path }) => path.startsWith('media/') && path.endsWith('.mp4'))
    .map(({ path, size }) => ['/' + path, size]));
  if (apexPilot) runtimePaths.push(...webLocales.map(({ id }) => toolHref(null, id).slice(1)), '/_activity/start');
  if (apexPilot) runtimePaths.push(...Object.keys(videos).sort());
  if (feedbackDatabase) runtimePaths.push('/api/feedback');
  if (runtimePaths.length > maxWorkerFirstPaths) throw new Error('The runtime manifest exceeds 100 Cloudflare Worker-first paths.');

  const absoluteOutput = resolve(output);
  const target = join(await realpath(dirname(absoluteOutput)), basename(absoluteOutput));
  for (const build of pilot ? [source, pilotSource] : [source]) {
    const fromSource = relative(build, target);
    if (!fromSource || (!isAbsolute(fromSource) && fromSource !== '..' && !fromSource.startsWith('..' + sep))) {
      throw new Error('Staging output must be outside the compiled release.');
    }
  }
  await mkdir(target);
  try {
    for (const { file, path, directory, content } of files.values()) {
      const destination = join(target, directory, path);
      const htmlEntry = apexPilot && directory === 'assets' && (
        /^[^/]+\.html$/u.test(path) || /^latex\/(?:index|editor-[a-z-]+)\.html$/u.test(path) ||
        infoFiles.has(path) || path === 'latex-pilot/index.html');
      if (!htmlEntry && content === undefined) {
        await copyReleaseAsset(file, destination, shareImmutableInputs);
        if (directory === 'r2' && isBusyTexWasm(path)) {
          entries.set(path, await stageRuntimeBrotli(join(target, directory), destination, entries.get(path)));
        }
      } else {
        const html = content ?? await readFile(file, 'utf8');
        const body = htmlEntry && /(?:rel="canonical"|name="strata-collaboration")/u.test(html)
          ? html.replace(/<head(?:\s[^<>]*)?>/iu, (head) => head + '\n    <meta name="build" content="' + sourceRevision + '">')
          : html;
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, body, { flag: 'wx' });
      }
    }
    if (staticBusyTex && !files.has(busyTexStaticPin.path) &&
        staticFiles < maxAssetCount && await stageBusyTexGzip(target)) {
      files.set(busyTexStaticPin.path, { path: busyTexStaticPin.path, size: busyTexStaticPin.bytes });
      paths.push(busyTexStaticPin.path);
      staticFiles++;
    }
    paths.sort();
    if (needsNotFoundPage) await writeFile(join(target, 'assets/404.html'), notFoundPage(), { flag: 'wx' });
    for (const { path, component } of versions) {
      await writeFile(join(target, 'assets', path), JSON.stringify({ commit: sourceRevision, component }) + '\n', { flag: 'wx' });
    }
    const redirects = assetRedirects + (customDomain === 'fellowera.com' ? publicAliases + retiredPdfReviewRoutes : '') + infoRedirects(files) + (pilot ? pilotEntryRedirects : '');
    await writeFile(join(target, 'assets/_redirects'), redirects, { flag: 'wx' });
    await writeFile(join(target, 'assets/_headers'), assetHeaders(files, pilot, customDomain), { flag: 'wx' });
    // The standalone Worker and account service use the same network normalization.
    await copyReleaseAsset(fileURLToPath(new URL('../src/shared/client-network.js', import.meta.url)), join(target, 'client-network.mjs'));
    const stageWorker = async (file, name) => {
      const source = await readFile(new URL(file, import.meta.url), 'utf8');
      await writeFile(join(target, name), source.replace("'../src/shared/client-network.js'", "'./client-network.mjs'"));
    };
    await stageWorker('./cloudflare-worker.mjs', 'worker.mjs');
    const objects = [...entries.values()].sort((a, b) => a.path.localeCompare(b.path));
    const manifest = { staticFiles, retainedStaticFiles, objects, ...(publicAccountApi && { publicAccountApi }) };
    await writeFile(join(target, 'runtime-objects.json'), JSON.stringify(manifest, null, 2) + '\n');
    await writeFile(join(target, 'static-assets.json'), JSON.stringify({ paths }, null, 2) + '\n');
    const workerOptions = apexPilot && Object.keys(videos).length ? ', ' + JSON.stringify({ latexPilot: true, videos }) :
      pilot ? ', { latexPilot: true }' : '';
    if (feedbackDatabase) {
      await stageWorker('./feedback.mjs', 'feedback.mjs');
      for (const file of ['rating-policy.mjs', 'rating-display.mjs', '../src/app/ratings-copy.json']) {
        await copyReleaseAsset(fileURLToPath(new URL(file, import.meta.url)), join(target, basename(file)));
      }
    }
    await writeFile(join(target, 'index.mjs'), "import { cloudflareWorker } from './worker.mjs';\n" +
      "import manifest from './runtime-objects.json' with { type: 'json' };\n" +
      (feedbackDatabase ? "import { withFeedback } from './feedback.mjs';\n" +
        "import { ratedAsset } from './rating-display.mjs';\n" +
        "import labels from './ratings-copy.json' with { type: 'json' };\n" : '') +
      `const site = cloudflareWorker(manifest.objects${workerOptions}${apexPilot ? ', ' + JSON.stringify(publicEntries) : ''}${feedbackDatabase ? ', ratedAsset.bind(null, labels)' : ''});\n` +
      (feedbackDatabase ? 'export default withFeedback(site);\n' : 'export default site;\n'));
    await writeFile(join(target, 'wrangler.json'), JSON.stringify({
      name: apexPilot ? fellowEraApexWorker : 'strata-tools',
      main: './index.mjs',
      compatibility_date: '2025-12-01',
      ...(customDomain === undefined ? {} : {
        workers_dev: false,
        preview_urls: false,
        // Leave the API tunnel in charge of all other paths, including OAuth discovery.
        routes: apexPilot ? [{ pattern: customDomain + '/*', zone_name: customDomain },
          ...(files.has(challengeFile) ? [{ pattern: 'api.' + customDomain + '/' + challengeFile, zone_name: customDomain }] : [])] :
          [{ pattern: customDomain, custom_domain: true }],
      }),
      assets: {
        directory: './assets', binding: 'ASSETS', html_handling: 'none', not_found_handling: '404-page',
        ...(runtimePaths.length > 0 && { run_worker_first: runtimePaths }),
      },
      ...(releaseTestPrefix && { vars: { RELEASE_TEST_IPV4_PREFIX: releaseTestPrefix } }),
      ...(apexPilot && { analytics_engine_datasets: [{ binding: 'SITE_EVENTS', dataset: 'fellowera_public' }] }),
      r2_buckets: [{ binding: 'TEX_RUNTIME', bucket_name: bucket }],
      ...(feedbackDatabase && {
        d1_databases: [{ binding: 'FEEDBACK_DB', database_name: 'fellowera-feedback', database_id: feedbackDatabase }],
        triggers: { crons: ['11 * * * *'] },
      }),
      ratelimits: [{
        name: 'TEX_RATE_LIMIT', namespace_id: '996041',
        simple: { limit: runtimeRequestLimit, period: runtimeRateWindow },
      }, ...(apexPilot ? [
        { name: 'FEEDBACK_RATE_LIMIT', namespace_id: '996042', simple: { limit: 5, period: 60 } },
      ] : []), ...(feedbackDatabase ? [
        { name: 'FEEDBACK_BURST_LIMIT', namespace_id: '996043', simple: { limit: 60, period: 60 } },
      ] : [])],
    }, null, 2) + '\n');
    return manifest;
  } catch (error) {
    // This invocation owns the output only after its exclusive mkdir succeeds.
    try { await rm(target, { recursive: true, force: true }); }
    catch (cleanupError) {
      if (Object.isExtensible(error)) error.cleanupError = cleanupError;
    }
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      'previous-stage': { type: 'string', multiple: true },
      'custom-domain': { type: 'string', multiple: true },
      'share-immutable-inputs': { type: 'boolean' },
      'latex-pilot-build': { type: 'string' },
      'source-revision': { type: 'string' },
      'feedback-database': { type: 'string' },
    },
  });
  const [input, output, bucket, ...priorManifests] = positionals;
  const previousStages = values['previous-stage'] ?? [];
  const [customDomain, duplicateDomain] = values['custom-domain'] ?? [];
  if (!input || !output || !bucket || previousStages.includes('') || duplicateDomain !== undefined) {
    throw new Error('Usage: node tools/cloudflare-release.mjs <dist> <staging-directory> <public-bucket> [prior-manifest ...] [--previous-stage <directory> ...] [--custom-domain <hostname>] [--share-immutable-inputs] [--latex-pilot-build <account-preview-dist>] [--source-revision <commit>] [--feedback-database <D1 ID>]');
  }
  const manifest = await prepareCloudflareRelease(input, output, bucket, priorManifests, {
    previousStages, customDomain, shareImmutableInputs: values['share-immutable-inputs'], latexPilotBuild: values['latex-pilot-build'],
    feedbackDatabase: values['feedback-database'],
    sourceRevision: values['source-revision'], releaseInputs: process.env.FELLOWERA_RELEASE_INPUTS,
  });
  console.log(JSON.stringify(manifest, null, 2));
}
