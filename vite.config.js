import { officeRuntime } from './tools/office-runtime.mjs';
import { cp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { chineseTemplateCoverage } from './tools/latex-public-fonts.mjs';
import { latexRuntimeAssets } from './tools/latex-runtime-vite.mjs';
import { webLocaleAssets } from './tools/web-locale-vite.mjs';
import { serialWorkerBuilds } from './tools/serial-worker-builds.mjs';
import { createLatexEntryBootstrap, publicToolPages } from './tools/tool-pages-vite.mjs';
import { verifySsfCalendar } from './tools/ssf-calendar.mjs';
import { exposePdfActualText } from './tools/pdfjs-actual-text.mjs';
import { reportPdfJsImageLimit } from './tools/pdfjs-image-limit.mjs';
import { pdfJsAnnotationResources } from './tools/pdfjs-annotation-resources.mjs';
import { accountHttpsOrigin } from './src/latex/accountEndpoint.js';
import { publicFontAssets, publicFontReference } from './src/latex/publicFont.js';
import { accountHumanCheckOrigin } from './src/shared/account-api.js';
import { wordRuntime } from './src/latex/runtime-config.js';
import { ocrModelCodes } from './src/pdf/ocr-languages.js';
import { forwardPdfSnapshotLimit, handlePdfSnapshotLimit } from './tools/embedpdf-bounded-save.mjs';
import { guardFreeTextOwner } from './tools/embedpdf-free-text-owner.mjs';
import { preserveTextSpacing } from './tools/embedpdf-text-spacing.mjs';
import { allowRadioWidgetReference } from './tools/embedpdf-radio-widget.mjs';
import { allowListSelectionIndices } from './tools/embedpdf-list-indices.mjs';

verifySsfCalendar();

const root = fileURLToPath(new URL('.', import.meta.url));
const publicRelease = process.env.STRATA_PUBLIC_RELEASE === '1';
const accountPreview = !publicRelease && process.env.STRATA_LATEX_ACCOUNT_PREVIEW === '1';
const publicAccount = publicRelease && process.env.FELLOWERA_PUBLIC_ACCOUNT === '1';
let latexEntryBootstrap;
const loadLatexEntryBootstrap = () => (latexEntryBootstrap ??= createLatexEntryBootstrap(accountPreview));
const accountApiOrigin = (accountPreview || publicAccount) && process.env.STRATA_LATEX_ACCOUNT_API_ORIGIN
  ? accountHttpsOrigin(process.env.STRATA_LATEX_ACCOUNT_API_ORIGIN) : null;
const pandocBinary = 'pandoc-wasm/src/pandoc.wasm';
const pandocBundle = wordRuntime.slice('engines/'.length);
const engines = {
  'pdf/cmaps': 'pdfjs-dist/cmaps',
  'pdf/standard_fonts': 'pdfjs-dist/standard_fonts',
  'pdf/iccs': 'pdfjs-dist/iccs',
  'pdf/wasm': 'pdfjs-dist/wasm',
  'pdf/LICENSE': 'pdfjs-dist/LICENSE',
  'pdf-security/qpdf.wasm': '@neslinesli93/qpdf-wasm/dist/qpdf.wasm',
  'latex/glyphtex-0.1.6/tectonic_wasm.wasm': 'glyphtex-engine/wasm/tectonic_wasm.wasm',
  'latex/glyphtex-0.1.6/tectonic-bundle.tar.gz': 'glyphtex-engine/wasm/tectonic-bundle.tar.gz',
  'latex/glyphtex-0.1.6/packs': 'glyphtex-engine/wasm/packs',
  'ocr/worker.min.js': 'tesseract.js/dist/worker.min.js',
  'ocr/worker.min.js.LICENSE.txt': 'tesseract.js/dist/worker.min.js.LICENSE.txt',
  'ocr/LICENSE': 'tesseract.js/LICENSE.md',
  'ocr/LICENSE-core': 'tesseract.js-core/LICENSE',
  'ocr/tesseract-core-lstm.wasm.js': 'tesseract.js-core/tesseract-core-lstm.wasm.js',
  'ocr/tesseract-core-simd-lstm.wasm.js': 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
  'ocr/tesseract-core-relaxedsimd-lstm.wasm.js': 'tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js',
  ...Object.fromEntries(ocrModelCodes.map((code) =>
    [`ocr/${code}.traineddata.gz`, `@tesseract.js-data/${code}/4.0.0_best_int/${code}.traineddata.gz`])),
};
const contentTypes = { '.js': 'text/javascript', '.wasm': 'application/wasm' };
const sourceFor = (source) => path.join(root, 'node_modules', source);

function workspaceActionCatalog() {
  const specifier = 'virtual:strata-workspace-actions';
  const moduleId = '\0' + specifier;
  const registry = path.join(root, 'harness/capabilities.json');
  return {
    name: 'strata-workspace-actions',
    resolveId(id) { if (id === specifier) return moduleId; },
    async load(id) {
      if (id !== moduleId) return;
      this.addWatchFile(registry);
      const { capabilities } = JSON.parse(await readFile(registry, 'utf8'));
      const entries = capabilities.filter(({ id, module }) => module !== 'engineering' && (id !== 'latex.account-preview' || accountPreview || publicAccount))
        .map(({ id, module, title, state, summary, aliases }) => ({ id, module, title, state, summary, aliases }));
      return 'export default ' + JSON.stringify(entries);
    },
  };
}

function fixedPageLabelsAfterMove(sections, pageCount, indexes, at, deleteSections, insertSections) {
  // Keep literal labels attached to their pages. Numbered sections operate in their own sequence.
  const selected = new Set(indexes);
  const movedLabels = new Map();
  const remaining = [];
  const movedNumbers = [];
  let numbered = [];
  let sourceSection = 0;
  let numberCount = 0;
  let insertion = 0;
  for (let index = 0; index < pageCount; index++) {
    if (sections[sourceSection + 1]?.firstPage === index) sourceSection++;
    const rule = sections[sourceSection];
    const fixed = rule.style === null ? rule : null;
    const moves = selected.has(index);
    if (!fixed) {
      if (rule.firstPage === index) numbered.push({ ...rule, firstPage: numberCount });
      if (moves) movedNumbers.push(numberCount);
      else if (remaining.length < at) insertion++;
      numberCount++;
    }
    if (!moves) remaining.push(fixed);
    else if (fixed) movedLabels.set(index, fixed);
  }
  if (movedNumbers.length && movedNumbers.length < numberCount) {
    numbered = insertSections(deleteSections(numbered, numberCount, movedNumbers), insertion, movedNumbers.length);
  }

  const order = remaining.slice(0, at).concat(indexes.map((index) => movedLabels.get(index) ?? null), remaining.slice(at));
  const projected = [];
  let numberIndex = 0;
  let numberSection = 0;
  for (const [firstPage, fixed] of order.entries()) {
    if (!fixed && numbered[numberSection + 1]?.firstPage === numberIndex) numberSection++;
    const rule = fixed ?? numbered[numberSection];
    const firstNumber = fixed ? 1 : rule.firstNumber + numberIndex++ - rule.firstPage;
    const previous = projected.at(-1);
    if (previous?.style === rule.style && previous.prefix === rule.prefix &&
        (fixed || previous.firstNumber + firstPage - previous.firstPage === firstNumber)) continue;
    projected.push({ ...rule, firstPage, firstNumber });
  }
  return projected;
}

function embedPdfCompatibility() {
  return {
    name: 'embedpdf-compatibility',
    transform(source, id) {
      const file = id.replaceAll('\\', '/').split('?')[0];
      if (/\/node_modules\/@embedpdf\/engine\/dist\/src-[^/]+\.js$/.test(file) && source.includes('kind: "document.saveBuffer"')) {
        return forwardPdfSnapshotLimit(source);
      }
      if (file.endsWith('/node_modules/@embedpdf/engine-services/dist/index.js')) {
        // Engine 3.2 advertises held but unused numbers in a signed incremental trailer.
        // Signed edits use native allocation. Explicit reservations remain available on demand.
        const reply = '\t\tthis.sessions.set(key, session);\n\t\treturn wirePack({\n\t\t\ttag: "open",';
        const security = 'new SecurityReader(this.runtime).checkPasswordPermissions(session, req.password ?? "")';
        const fields = `security: ${security},\n\t\t\tprotection: this.probeProtection(session),\n\t\t\t...req.reserveObjectNumbers ?`;
        if (source.split(reply).length !== 2 || source.split(fields).length !== 2) {
          throw new Error('Recheck the EmbedPDF signed-open reservation compatibility patch.');
        }
        // Engine 3.2 stamps /M on every update. Finishing an XFDF import by linking
        // a reply to an existing parent would make an old status the newest one.
        const prepare = 'patch = pdfResolveAnnotationPatch(currentDto, patch, { describeFont: writeContext.describeFont });';
        const stamp = 'writeAnnotationModified(fn, mem, annotPtr);';
        if (source.split(prepare).length !== 2 || source.split(stamp).length !== 2) {
          throw new Error('Recheck the EmbedPDF review reply date compatibility patch.');
        }
        const restoring = `const restoresReply = !resources && !currentDto.reply && patch.reply &&
\t\t\t\tObject.keys(patch).length === 5 && Object.hasOwn(patch, "modifiedAt") && patch.modifiedAt === currentDto.modifiedAt &&
\t\t\t\t["locked", "lockedContents", "readOnly"].every(key => !currentDto[key] && typeof patch[key] === "boolean");`;
        source = source.replace(prepare, restoring + '\n\t\t\t' + prepare).replace(stamp, 'if (!restoresReply) ' + stamp);
        // The raw PDFium type distinguishes reference (9), dictionary (6) and an absent key (0).
        const freeTextRecord = '\treturn {\n\t\t...base,\n\t\tsubtype: "free-text",\n\t\tintent,';
        if (source.split(freeTextRecord).length !== 2) throw new Error('Recheck the EmbedPDF FreeText appearance read.');
        const appearanceBinding = `\tconst appearanceType = fn.FPDFAnnot_GetValueType(annotPtr, "AP");
\tconst appearanceBinding = appearanceType === 9 ? "indirect" : appearanceType === 6 ? "direct" :
\t\tappearanceType === 0 && !fn.FPDFAnnot_HasKey(annotPtr, "AP") ? "absent" : undefined;
${freeTextRecord.replace('\n\t\tintent,', '\n\t\t...(appearanceBinding && { appearanceBinding }),\n\t\tintent,')}`;
        source = source.replace(reply, reply.replace('\n\t\treturn', `\n\t\tconst security = ${security};\n\t\tconst protection = this.probeProtection(session);\n\t\treturn`))
          .replace(fields, 'security,\n\t\t\tprotection,\n\t\t\t...req.reserveObjectNumbers && (req.kind !== "open.fatMem" || !protection?.judged) ?')
          .replace(freeTextRecord, appearanceBinding);
        return allowListSelectionIndices(allowRadioWidgetReference(guardFreeTextOwner(preserveTextSpacing(handlePdfSnapshotLimit(source))), file), file);
      }
      if (!file.includes('/node_modules/@embedpdf/engine-core/dist/')) return;
      // The pinned engine folds ß to ss but stops at ß for capital ẞ.
      // Change the index version with the fold so cached search text is rebuilt.
      if (/\/calibrate-[^/]+\.js$/.test(file)) {
        const fold = 'if (!options.keepCase) piece = piece.toUpperCase().toLowerCase();';
        const version = 'const SEARCH_FOLD_VERSION = 2;';
        const units = 'for (const cp of original) {';
        if (source.split(fold).length !== 2 || source.split(version).length !== 2 || source.split(units).length !== 2) {
          throw new Error('Recheck the EmbedPDF search index compatibility patch.');
        }
        // Treat zero-width spaces as word boundaries before the engine drops
        // Unicode format controls. This substitution preserves every offset.
        return source.replace(version, 'const SEARCH_FOLD_VERSION = 2002;')
          .replace(units, 'for (const cp of original.replaceAll("\\u200b", " ")) {')
          .replace(fold, 'if (!options.keepCase) piece = piece === "ẞ" ? "ss" : piece.toUpperCase().toLowerCase();');
      }
      if (/\/regex-[^/]+\.js$/.test(file)) {
        // The engine may find several code units in one printed character.
        // Store each original range only once before computing continuation cursors.
        const append = 'out.push(toOriginalRange(haystack, at, needle.length));';
        const boundaries = [
          'if (!query.ignoreWhitespace) return !wordBefore(haystack.folded, at) && !wordAt(haystack.folded, at + needleLength);',
          'const { start, count } = toOriginalRange(haystack, at, needleLength);',
          'return !wordBefore(haystack.original, start) && !wordAt(haystack.original, start + count);',
        ].join('\n\t');
        if (source.split(append).length !== 2 || source.split(boundaries).length !== 2) {
          throw new Error('Recheck the EmbedPDF literal hit compatibility patch.');
        }
        // Marks and join controls do not split words. Dropping whitespace
        // must not create whole words within one folded glyph (ﬁ, ß).
        return source.replace(boundaries, [
          'const extension = /(?!\\u200b)[\\p{M}\\p{Cf}]/u;',
          'let text = haystack.folded, left = at, right = at + needleLength;',
          'if (query.matchDiacritics && right < text.length && MARK.test(String.fromCodePoint(text.codePointAt(right)))) return false;',
          'if (query.ignoreWhitespace) {',
          '  const { map } = haystack;',
          '  if (map[at - 1] === map[at] || map[right - 1] === map[right]) return false;',
          '  const { start, count } = toOriginalRange(haystack, at, needleLength);',
          '  text = haystack.original;',
          '  left = start;',
          '  right = start + count;',
          '  while (right < text.length && extension.test(String.fromCodePoint(text.codePointAt(right)))) {',
          '    right += text.codePointAt(right) > 0xffff ? 2 : 1;',
          '  }',
          '}',
          'while (left > 0) {',
          '  const previous = left - (left >= 2 && text.codePointAt(left - 2) > 0xffff ? 2 : 1);',
          '  if (!extension.test(String.fromCodePoint(text.codePointAt(previous)))) break;',
          '  left = previous;',
          '}',
          'return !wordBefore(text, left) && !wordAt(text, right);',
        ].join('\n')).replace(append, [
          'const hit = toOriginalRange(haystack, at, needle.length);',
          'const last = out[out.length - 1];',
          'if (!last || last.start !== hit.start || last.count !== hit.count) out.push(hit);',
        ].join('\n'));
      }
      const radioSource = allowRadioWidgetReference(source, file);
      const formSource = allowListSelectionIndices(radioSource ?? source, file) ?? radioSource;
      source = formSource ?? source;
      if (/\/Change-[^/]+\.js$/.test(file)) {
        // Engine 3.2 drops a literal section when its last page moves. Keep native undo in the same transaction.
        const old = 'return sectionsAfterInsert(sectionsAfterDelete(sections, pageCount, indexes), at, indexes.length);';
        const oldPrediction = 'return listOf(moved, sectionsAfterMove(list.labels, pages.length, indexesOf(pages, refs), moved.findIndex((page) => keyOf(page) === first)), list);';
        if (source.split(old).length !== 2 || source.split(oldPrediction).length !== 2) {
          throw new Error('Recheck the EmbedPDF page label compatibility patch.');
        }
        // The prediction must use the moved references in their supplied order for literal labels.
        const prediction = `let indexes = indexesOf(pages, refs);
\tif (list.labels.some(({ style }) => style === null)) {
\t\tconst bySource = new Map(indexes.map((index) => [keyOf(pages[index]), index]));
\t\tindexes = refs.map((ref) => bySource.get(encodePageKey(ref)));
\t}
\treturn listOf(moved, sectionsAfterMove(list.labels, pages.length, indexes, moved.findIndex((page) => keyOf(page) === first)), list);`;
        return source.replace(old, () => `if (!sections.some(({ style }) => style === null)) ${old}\n` +
          `\treturn (${fixedPageLabelsAfterMove.toString()})(sections, pageCount, indexes, at, sectionsAfterDelete, sectionsAfterInsert);`)
          .replace(oldPrediction, prediction);
      }
      // Engine 3.2 selects both reply and popup relationship keys. Zod 4 only accepts keys present in the selected schema.
      if (file.endsWith('/validation.js')) {
        const old = 'linked.map((name) => [name, true])';
        if (!source.includes(old)) throw new Error('Recheck the EmbedPDF annotation compatibility patch.');
        return source.replace(old, 'linked.filter((name) => Object.hasOwn(declaration.fileSchemas.create.shape, name)).map((name) => [name, true])');
      }
      if (/\/schema-[^/]+\.js$/.test(file) && source.includes('function withCatchAll(')) {
        const old = 'const { discriminator, optionsMap } = union._def;';
        if (!source.includes(old)) throw new Error('Recheck the EmbedPDF annotation read compatibility patch.');
        return source.replace(old, 'const { discriminator } = union.def;\n\tconst optionsMap = new Set(union.options.map((option) => option.shape[discriminator].value));');
      }
      return formSource;
    },
  };
}

function postgresWasmUrl() {
  return {
    name: 'postgres-wasm-url',
    enforce: 'pre',
    transform(source, id) {
      const file = id.replaceAll('\\', '/').split('?')[0];
      if (!file.endsWith('/node_modules/libpg-query/wasm/libpg-query.js')) return;
      // Use one fingerprinted Vite asset for the wrapper's own eager worker initialization.
      const lookup = 'return locateFile("libpg-query.wasm")';
      const footer = source.lastIndexOf('if(typeof exports==="object"&&typeof module==="object"){module.exports=PgQueryModule;');
      if (!source.includes(lookup) || footer < 0) throw new Error('Recheck the pinned PostgreSQL parser wrapper.');
      const body = source.slice(0, footer).replace(lookup, 'return parserWasmUrl');
      return "import parserWasmUrl from './libpg-query.wasm?url';\n" + body + '\nexport default PgQueryModule;\n';
    },
  };
}

// Vite strips worker entry exports by default. PDF.js also uses this one
// as a regular ES module when the browser cannot start a worker.
function pdfParserEntry() {
  return {
    name: 'pdfjs-parser-entry',
    options(config) {
      if (typeof config.input === 'string' && config.input.replaceAll('\\', '/').endsWith('/src/pdf/pdf.worker.js')) {
        return { ...config, preserveEntrySignatures: 'strict' };
      }
    },
  };
}

function pdfJsOpeningDestinations() {
  return {
    name: 'pdfjs-opening-destinations',
    enforce: 'pre',
    transform(source, id) {
      if (id.includes('?worker&url') || !/\/pdfjs-dist\/(?:legacy\/)?build\/pdf\.worker\.mjs$/u.test(id.replaceAll('\\', '/').split('?')[0])) return;
      const opening = '  get openAction() {\n    const obj = this.#catDict.get("OpenAction");\n    const openAction = new Map();';
      const openingDict = opening + '\n    if (obj instanceof Dict) {';
      const outline = '      const title = outlineDict.get("Title");';
      const link = `    this.data.borderColor ||= this.data.color;
    Catalog.parseDestDictionary({
      destDict: dict,
      resultObj: this.data,
      docBaseUrl: annotationGlobals.baseUrl,
      docAttachments: annotationGlobals.attachments
    });`;
      if ([openingDict, outline, link].some((anchor) => source.split(anchor).length !== 2)) {
        throw new Error('Recheck the pinned PDF.js destination adapter.');
      }
      const radioValue = '    this.data.buttonValue = this._getExportValue(onState, optInfo, params.xref);';
      if (source.split(radioValue).length !== 2) throw new Error('Recheck the pinned PDF.js radio appearance adapter.');
      const choiceWidget = 'class ChoiceWidgetAnnotation extends WidgetAnnotation {';
      const choiceFlags = '    this.data.multiSelect = this.hasFieldFlag(AnnotationFieldFlag.MULTISELECT);';
      if ([choiceWidget, choiceFlags].some((anchor) => source.split(anchor).length !== 2)) {
        throw new Error('Recheck the pinned PDF.js list selection adapter.');
      }
      const selectedChoiceLabels = `
  #selectedReadingLabels(dict) {
    const owner = dict.has("T") ? dict : dict.get("Parent");
    if (!(owner instanceof Dict)) return;
    const indices = owner.getArray("I");
    const options = this.data.options;
    if (!Array.isArray(indices) || !indices.length || indices.length > options.length ||
        (indices.length > 1 && !this.data.multiSelect)) return;
    if (owner !== dict) {
      const kids = owner.get("Kids");
      if (!(this.ref instanceof Ref) || !Array.isArray(kids) ||
          !kids.some((kid) => kid instanceof Ref && isRefsEqual(kid, this.ref))) return;
      if (dict.has("I") && (!Array.isArray(this.indices) ||
          this.indices.length !== indices.length || this.indices.some((index, i) => index !== indices[i]))) return;
    }
    const saved = getInheritableProperty({ dict, key: "V", getArray: true });
    const values = Array.isArray(saved) ? saved : [saved];
    if (values.length !== indices.length) return;
    const counts = new Map();
    for (const value of values) {
      if (typeof value !== "string") return;
      const code = this._decodeFormValue(value);
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    const labels = [];
    let previous = -1;
    for (const index of indices) {
      if (!Number.isInteger(index) || index <= previous || index >= options.length) return;
      const { exportValue, displayValue } = options[index];
      const count = counts.get(exportValue);
      if (!count || typeof displayValue !== "string") return;
      counts.set(exportValue, count - 1);
      previous = index;
      labels.push(displayValue);
    }
    return labels;
  }
`;
      const typedDestination = `  #typedNamedDestination(operand) {
    const legacy = operand instanceof Name ? this.#catDict.get("Dests") : null;
    const names = typeof operand === "string" ? this.#catDict.get("Names") : null;
    const raw = legacy instanceof Dict ? legacy.get(operand.name) :
      names instanceof Dict && names.has("Dests") ? new NameTree(names.getRaw("Dests"), this.xref).get(operand) : null;
    return fetchDest(raw);
  }
  resolveLegacyNamedDestination(dict, data) {
    if (typeof data.dest !== "string") return;
    const action = dict.get("A");
    const operand = action instanceof Dict ? (isName(action.get("S"), "GoTo") ? action.get("D") : null) : dict.get("Dest");
    if (!(operand instanceof Name)) return;
    try {
      const legacy = this.#typedNamedDestination(operand);
      // The untyped lookup favors the name tree when both tables define this spelling.
      if (legacy && this.#typedNamedDestination(operand.name)) data.dest = legacy;
    } catch (error) {
      if (error instanceof MissingDataException) throw error;
    }
  }
`;
      // PDF.js 6.5 reports explicit opening destinations and defaults absent PageMode to UseNone.
      // Keep the native return path. The legacy bundle renames the shadow helper.
      return source.replace(openingDict, typedDestination + opening + `
    const navigation = this.#catDict.get("PageMode");
    if (navigation instanceof Name) openAction.set("navigation", navigation.name);
    const operand = obj instanceof Dict && isName(obj.get("S"), "GoTo") ? obj.get("D") : obj;
    if (operand instanceof Name || typeof operand === "string") {
      const destination = this.#typedNamedDestination(operand);
      if (destination) openAction.set("dest", destination);
    } else if (obj instanceof Dict) {`).replace(outline, `      this.resolveLegacyNamedDestination(outlineDict, data);\n${outline}`)
        .replace(link, `${link}\n    annotationGlobals.catalog.resolveLegacyNamedDestination(dict, this.data);`)
        // A saved off appearance can distinguish widgets with the same export value. Shared resources stay ambiguous.
        .replace(radioValue, `    if (!this._needAppearances && this.appearance && isName(params.dict.get("AS"), "Off")) {
      const offAppearance = normalAppearance.getRaw("Off");
      let distinctOff = true;
      for (const [state, appearance] of normalAppearance.getRawEntries()) {
        if (state === "Off") continue;
        if (appearance === offAppearance ||
            (appearance instanceof Ref && offAppearance instanceof Ref && isRefsEqual(appearance, offAppearance))) {
          distinctOff = false;
          break;
        }
      }
      if (distinctOff) {
        this.data.radioAppearanceOff = true;
      }
    }
${radioValue}`)
        .replace(choiceWidget, choiceWidget + selectedChoiceLabels)
        .replace(choiceFlags, `${choiceFlags}
    if (!this.data.combo) {
      const labels = this.#selectedReadingLabels(dict);
      if (labels) this.data.choiceDisplayLabels = labels;
    }`);
    },
  };
}

function engineAssets() {
  let output;
  let building;
  return {
    name: 'local-engine-assets',
    configResolved(config) {
      output = path.resolve(config.root, config.build.outDir, 'engines');
      building = config.command === 'build';
    },
    configureServer(server) {
      server.middlewares.use('/engines', async (req, res, next) => {
        const name = (req.url ?? '').split('?')[0].slice(1);
        if (!/^[\w./-]+$/.test(name) || name.split('/').includes('..')) return next();
        if (name === pandocBundle) {
          res.setHeader('Content-Type', 'application/gzip');
          try { await pipeline(createReadStream(sourceFor(pandocBinary)), createGzip(), res); }
          catch { if (!res.destroyed) res.destroy(); }
          return;
        }
        const entry = Object.keys(engines).find((key) => name === key || name.startsWith(key + '/'));
        if (!entry) return next();
        const file = sourceFor(engines[entry]) + name.slice(entry.length);
        try {
          if (!(await stat(file)).isFile()) return next();
          res.setHeader('Content-Type', contentTypes[path.extname(file)] ?? 'application/octet-stream');
          createReadStream(file).pipe(res);
        } catch { next(); }
      });
    },
    async closeBundle() {
      if (!building) return;
      await Promise.all(Object.entries(engines).map(async ([name, source]) => {
        const target = path.join(output, name);
        await mkdir(path.dirname(target), { recursive: true });
        const input = sourceFor(source);
        if ((await stat(input)).isDirectory()) await cp(input, target, { recursive: true });
        else await writeFile(target, await readFile(input));
      }));
      const chunks = path.resolve(output, '../assets');
      for (const file of await readdir(chunks)) {
        if (!/^embedpdf-[\w-]+\.wasm$/u.test(file)) continue;
        const binary = path.join(chunks, file);
        await pipeline(createReadStream(binary), createGzip({ level: 9 }), createWriteStream(binary + '.gz'));
      }
      const wordReader = path.join(output, pandocBundle);
      await mkdir(path.dirname(wordReader), { recursive: true });
      await pipeline(createReadStream(sourceFor(pandocBinary)), createGzip(), createWriteStream(wordReader));
      // Write shipped public files as new build outputs on platforms where copying preserves timestamps.
      const publicEngines = await readdir(path.join(root, 'public', 'engines', 'latex'), { withFileTypes: true });
      const glyphtexReleases = publicEngines.filter((entry) => entry.isDirectory()).map(({ name }) => 'engines/latex/' + name);
      for (const directory of ['engines/diagram', 'engines/pdf-edit', 'engines/office-fonts', 'engines/pdf-signature', ...glyphtexReleases, 'latex']) {
        const from = path.join(root, 'public', directory);
        const files = (await readdir(from, { withFileTypes: true })).filter((file) => file.isFile());
        await Promise.all(files.map(async ({ name }) => {
          await writeFile(path.join(output, '..', directory, name), await readFile(path.join(from, name)));
        }));
      }
      await Promise.all(publicFontAssets.map(async ({ source, size, sha256 }) => {
        const file = path.resolve(output, '..', source);
        const hash = createHash('sha256');
        for await (const bytes of createReadStream(file)) hash.update(bytes);
        if ((await stat(file)).size !== size || hash.digest('hex') !== sha256) {
          throw new Error('The released font asset ' + source + ' differs from ' + publicFontReference +
            '. Retain the original file for existing projects and use a new path and reference for the replacement.');
        }
      }));
      const glyphIndex = 'latex/glyphtex-0.1.6/packs/packs-index.json';
      await writeFile(path.join(output, glyphIndex), await readFile(sourceFor(engines['latex/glyphtex-0.1.6/packs'] + '/packs-index.json')));
      // Include licensing beside the bundled frontend and language models.
      const licenses = {
        React: 'react/LICENSE',
        'React DOM': 'react-dom/LICENSE',
        'Lossless JSON': 'lossless-json/LICENSE.md',
        jsonrepair: 'jsonrepair/LICENSE.md',
        entities: 'entities/LICENSE',
        'bidi-js': 'bidi-js/LICENSE.txt',
        'HarfBuzz.js': 'harfbuzzjs/LICENSE',
        'EmbedPDF Engine': '@embedpdf/engine/LICENSE',
        'EmbedPDF Engine Core': '@embedpdf/engine-core/LICENSE',
        'EmbedPDF Engine Services': '@embedpdf/engine-services/LICENSE',
        'EmbedPDF Core Signature': '@embedpdf/core-signature/LICENSE',
        'EmbedPDF Runtime': '@embedpdf/engine-runtime-wasm32/LICENSE',
        'EmbedPDF Runtime notice': '@embedpdf/engine-runtime-wasm32/NOTICE.md',
        'EmbedPDF Core Fonts': '@embedpdf/core-fonts/LICENSE',
        'EmbedPDF fallback fonts': '@embedpdf/default-fallback-fonts/NOTICE.md',
        'PDF-lib': 'pdf-lib/LICENSE.md',
        Pica: 'pica/LICENSE', Glur: 'glur/LICENSE', Multimath: 'multimath/LICENSE',
        'JPEGli WebAssembly wrapper': '@winrisef/jpegli-wasm/LICENSE',
        KaTeX: 'katex/LICENSE',
        'PDF-lib Standard Fonts': '@pdf-lib/standard-fonts/LICENSE.md',
        'QPDF WebAssembly wrapper': '@neslinesli93/qpdf-wasm/LICENSE',
        'Fontkit, dfa and the brotli.js adapter (Devon Govett)': 'fontkit/LICENSE',
        fflate: 'fflate/LICENSE',
        restructure: 'restructure/LICENSE',
        'Unicode IDNA2008': 'unicode-idna2008/LICENSE',
        'Unicode Properties': 'unicode-properties/LICENSE',
        'Unicode Segmenter': 'unicode-segmenter/LICENSE',
        'Unicode Trie': 'unicode-trie/LICENSE',
        'base64-js': 'base64-js/LICENSE',
        pako: 'pako/LICENSE',
        UTIF2: 'utif2/LICENSE',
        'zip.js': '@zip.js/zip.js/LICENSE',
        docx: 'docx/LICENSE',
        YAML: 'yaml/LICENSE',
        PKIjs: 'pkijs/LICENSE',
        ASN1js: 'asn1js/LICENSE',
        'Forge (BSD-3-Clause option)': 'node-forge/LICENSE',
        PVUtils: 'pvutils/LICENSE',
        PVTSUtils: 'pvtsutils/LICENSE',
        tslib: 'tslib/LICENSE.txt',
        'Peculiar Utils': '@peculiar/utils/LICENSE',
        'Noble Hashes': '@noble/hashes/LICENSE',
        'ByteStreamJS': 'bytestreamjs/LICENSE',
        'Spreadsheet Format': 'ssf/LICENSE',
        'frac': 'frac/LICENSE',
        'XML characters': 'xmlchars/LICENSE',
        Zod: 'zod/LICENSE',
        Lucide: 'lucide-react/LICENSE',
        Inter: '@fontsource-variable/inter/LICENSE',
        'IBM Plex Mono': '@fontsource/ibm-plex-mono/LICENSE',
        'Perfect Freehand': 'perfect-freehand/LICENSE',
        'SheetJS Community Edition': 'xlsx/LICENSE',
        'Siglum Engine': '@siglum/engine/LICENSE',
        'Siglum File System': '@siglum/filesystem/LICENSE',
        'GlyphTeX Engine': 'glyphtex-engine/LICENSE',
        'CodeMirror Editor View': '@codemirror/view/LICENSE',
        'CodeMirror Legacy Modes': '@codemirror/legacy-modes/LICENSE',
        'CodeMirror State': '@codemirror/state/LICENSE',
        'CodeMirror Commands': '@codemirror/commands/LICENSE',
        'CodeMirror Language': '@codemirror/language/LICENSE',
        'CodeMirror Autocomplete': '@codemirror/autocomplete/LICENSE',
        'CodeMirror Search': '@codemirror/search/LICENSE',
        'CodeMirror Lint': '@codemirror/lint/LICENSE',
        'Lezer Highlight': '@lezer/highlight/LICENSE',
        Yjs: 'yjs/LICENSE',
        'Yjs WebSocket': 'y-websocket/LICENSE',
        'Yjs IndexedDB': 'y-indexeddb/LICENSE',
        'Yjs CodeMirror Binding': 'y-codemirror.next/LICENSE',
        jsdiff: 'diff/LICENSE',
      };
      const notices = await Promise.all(Object.entries(licenses).map(async ([name, file]) => name + '\n\n' + await readFile(sourceFor(file), 'utf-8')));
      for (const file of ['THIRD_PARTY_NOTICES.md', 'licenses/JPEGLI-LICENSE', 'licenses/JPEGLI-PATENTS',
        'licenses/HIGHWAY-LICENSE', 'licenses/EMSCRIPTEN-LICENSE', 'licenses/LIBJPEG-TURBO-LICENSE.md', 'licenses/README.ijg']) {
        notices.push('JPEGli · ' + file + '\n\n' + await readFile(sourceFor('@winrisef/jpegli-wasm/' + file), 'utf-8'));
      }
      notices.push(await readFile(path.join(root, 'public/latex/THIRD-PARTY-BIBLIOGRAPHY.txt'), 'utf-8'));
      const nanoid = createRequire(sourceFor('docx/package.json')).resolve('nanoid');
      notices.push('NanoID for docx\n\n' + await readFile(path.join(path.dirname(nanoid), 'LICENSE'), 'utf-8'));
      notices.push(await readFile(path.join(root, 'public/licenses/office-NOTICE.txt'), 'utf-8'));
      notices.push('sRGB-v2-magic.icc from Compact ICC Profiles (CC0-1.0), used for PDF/A-2b. https://github.com/saucecontrol/Compact-ICC-Profiles');
      notices.push('Saxes\n\n' + await readFile(path.join(root, 'public/licenses/saxes-6.0.0.txt'), 'utf-8'));
      notices.push('Brotli decoder\nCopyright 2013 Google Inc. All Rights Reserved.\n\n' +
        await readFile(path.join(root, 'public/licenses/brotli-decoder-Apache-2.0.txt'), 'utf-8'));
      for (const name of ['qpdf-LICENSE.txt', 'qpdf-NOTICE.md', 'qpdf-zlib-LICENSE.txt', 'qpdf-jpeg-turbo-LICENSE.md', 'qpdf-jpeg-turbo-README.ijg']) {
        notices.push(name + '\n\n' + await readFile(path.join(root, 'public/licenses', name), 'utf-8'));
      }
      const drawingLicenses = ['graphviz-NOTICE.txt', 'viz-js-3.31.0.txt', 'graphviz-16.1.0.txt', 'graphviz-expat-2.8.5.txt',
        'dbml-NOTICE.txt', 'dbml-Apache-2.0.txt', 'postgres-NOTICE.txt', 'postgres-PostgreSQL.txt', 'postgres-libpg-query.txt',
        'StrataFigureSans-DejaVu.txt'];
      for (const name of drawingLicenses) {
        const text = await readFile(path.join(root, 'public/licenses', name));
        await writeFile(path.join(output, '../licenses', name), text);
      }
      for (const [upstream, name] of [['LICENSE.txt', 'd2-license-0.1.34.txt'], ['THIRD_PARTY_NOTICES.txt', 'd2-third-party-0.1.34.txt']]) {
        await writeFile(path.join(output, '../licenses', name), await readFile(sourceFor('@d2lang/d2/' + upstream)));
      }
      await writeFile(path.join(output, '../licenses/d2-NOTICE.txt'), await readFile(path.join(root, 'public/licenses/d2-NOTICE.txt')));
      await writeFile(path.join(output, '../licenses/postgres-wrapper-MIT.txt'), await readFile(sourceFor('libpg-query/LICENSE')));
      const officeLicenses = [
        ['pandoc-wasm/LICENSE', 'pandoc-wasm-1.1.0.txt'],
        ['@bjorn3/browser_wasi_shim/LICENSE-MIT', 'browser-wasi-shim-0.4.2.txt'],
      ];
      for (const [source, name] of officeLicenses) {
        const license = await readFile(sourceFor(source), 'utf-8');
        await writeFile(path.join(output, '../licenses', name), license);
        notices.push(name + '\n\n' + license);
      }
      for (const name of ['pandoc-3.10-GPL-2.txt', 'pandoc-3.10-NOTICE.md']) {
        const license = await readFile(path.join(root, 'public/licenses', name));
        await writeFile(path.join(output, '../licenses', name), license);
        if (name.endsWith('.md')) notices.push(license.toString('utf-8'));
      }
      const markdownLicense = await readFile(sourceFor('@lezer/markdown/LICENSE'), 'utf-8');
      await writeFile(path.join(output, '../licenses/lezer-markdown-1.8.1.txt'), markdownLicense);
      notices.push(await readFile(path.join(root, 'public/licenses/unicode-3.0.txt'), 'utf-8'));
      notices.push('Lezer Markdown\n\n' + markdownLicense);
      notices.push('Strata Figure Sans (subset of DejaVu Sans 2.35)\n\n' +
        await readFile(path.join(root, 'public/licenses/StrataFigureSans-DejaVu.txt'), 'utf-8'));
      notices.push('Noto Sans Regular for generated PDF contents pages\n\n' +
        await readFile(path.join(root, 'public/engines/pdf-edit/Noto-Sans-OFL.txt'), 'utf-8'));
      await writeFile(path.join(output, '../THIRD-PARTY.txt'), notices.join('\n\n'));
    },
  };
}

export default defineConfig({
  base: './',
  appType: 'mpa',
  define: {
    __STRATA_PUBLIC_RELEASE__: JSON.stringify(publicRelease),
    __STRATA_CHINESE_TEMPLATE_COVERAGE__: JSON.stringify(chineseTemplateCoverage(path.join(root, 'public'))),
    __STRATA_LATEX_ACCOUNT_PREVIEW__: JSON.stringify(accountPreview),
    __STRATA_FELLOWERA_PUBLIC_ACCOUNT__: JSON.stringify(publicAccount),
    __STRATA_LATEX_ACCOUNT_API_ORIGIN__: JSON.stringify(accountApiOrigin),
  },
  build: { rollupOptions: { input: { reader: path.join(root, 'index.html'), latex: path.join(root, 'latex/index.html') } } },
  resolve: { alias: [
    { find: /^pdfjs-dist$/u, replacement: sourceFor('pdfjs-dist/legacy/build/pdf.mjs') },
    { find: /^blake3-wasm(?:\/browser\.js)?$/, replacement: path.join(root, 'src/latex/blake3-disabled.js') },
    { find: 'strata-pandoc-core', replacement: sourceFor('pandoc-wasm/src/core.js') },
  ] },
  optimizeDeps: {
    // A worker-only import discovered after opening a file can trigger a
    // development reload and discard the active validation or conversion.
    entries: ['index.html', 'latex/index.html', 'src/**/*.worker.js'],
    include: [
      'pdfjs-dist/image_decoders/pdf.image_decoders.mjs',
      '@embedpdf/engine-runtime-wasm32',
      '@neslinesli93/qpdf-wasm',
      'strata-pandoc-core', 'nspell', 'utif2',
    ],
    exclude: ['@winrisef/jpegli-wasm', 'harfbuzzjs', 'pdfjs-dist', 'pdfjs-dist/legacy/build/pdf.mjs', 'libpg-query', '@embedpdf/engine', '@embedpdf/engine-core', '@embedpdf/engine-services'],
  },
  worker: {
    format: 'es',
    plugins: serialWorkerBuilds(() => [
      pdfParserEntry(), embedPdfCompatibility(), pdfJsOpeningDestinations(), pdfJsAnnotationResources(), reportPdfJsImageLimit(), exposePdfActualText(), postgresWasmUrl(),
    ]),
    rollupOptions: {
      output: {
        // Chromium matches the worker script URL against the service worker scope.
        entryFileNames: ({ facadeModuleId }) => /\/src\/latex\/[^/]+\.worker\.js$/.test(facadeModuleId ?? '')
          ? 'latex/runtime/workers/[name]-[hash].js'
          : 'assets/[name]-[hash].js',
      },
    },
  },
  plugins: [react(), officeRuntime(), webLocaleAssets(), embedPdfCompatibility(), pdfJsOpeningDestinations(), pdfJsAnnotationResources(), reportPdfJsImageLimit(), exposePdfActualText(), postgresWasmUrl(), engineAssets(),
    latexRuntimeAssets({ strictPublicFonts: publicRelease || accountPreview }), workspaceActionCatalog(), publicToolPages({ accountPreview, publicAccount, loadLatexEntryBootstrap }), {
    name: 'document-content-policy',
    apply: 'build',
    transformIndexHtml: {
      order: 'pre',
      async handler(_html, context) {
        const latex = context.path.endsWith('/latex/index.html');
        const bootstrapPolicy = latex ? ' ' + (await loadLatexEntryBootstrap()).scriptHash : '';
        const challenge = publicAccount || latex && accountPreview ? accountHumanCheckOrigin : '';
        const frames = [!latex && 'blob:', challenge].filter(Boolean).join(' ');
        const tags = [{
          tag: 'meta', injectTo: 'head-prepend',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'" + bootstrapPolicy + (challenge ? ' ' + challenge : '') +
              "; connect-src 'self' http://127.0.0.1:*" +
              (latex ? ' data: https://packages.siglum.org' : '') +
              (accountApiOrigin && (latex || publicAccount) ? ' ' + accountApiOrigin : '') +
              (latex && accountApiOrigin ? ' ' + accountApiOrigin.replace(/^https:/u, 'wss:') : '') +
              (latex && (accountPreview || publicAccount) ? ' https://raw.githubusercontent.com' : '') +
              (latex && !publicRelease && !accountPreview && !publicAccount ? ' ws://127.0.0.1:* ws://localhost:* wss:' : '') +
              "; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; font-src 'self' blob: data:; img-src 'self' blob: data:;" +
              (frames ? ' frame-src ' + frames + ';' : '') +
              " base-uri 'none'; object-src 'none'; form-action 'none'",
          },
        }];
        if (latex && (publicRelease || accountPreview || publicAccount)) tags.push({
          tag: 'meta', injectTo: 'head',
          attrs: { name: 'strata-collaboration', content: publicAccount ? 'account-enabled' : publicRelease ? 'local-only' : 'account-preview' },
        });
        return tags;
      },
    },
  }],
});
