const marker = JSON.stringify('FellowEra.ImageLimit');

function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('Recheck the pinned PDF.js image limit adapter.');
  return source.replace(anchor, replacement);
}

function traceImageLimits(source) {
  // PDF.js discards authored mark points so only the renderer can add this signal.
  const skip = `      const msg = "Image exceeded maximum allowed size and was removed.";
      if (!ignoreErrors) {
        throw new Error(msg);
      }
      warn(msg);
      return;`;
  source = replaceOnce(source, skip, `      const msg = "Image exceeded maximum allowed size and was removed.";
      if (!ignoreErrors) {
        const error = new Error(msg);
        error.fellowEraImageLimit = true;
        throw error;
      }
      warn(msg);
      let optionalContent;
      try {
        if (dict.has("OC")) optionalContent = await this.parseMarkedContentProps(dict.get("OC"), resources);
      } catch {
        // An unreadable image layer cannot establish that the omitted image was hidden.
      }
      operatorList.addImageOps(OPS.markPoint, [${marker}, true], optionalContent);
      return;`);
  // Type 3 font parsing uses strict errors and leaves an empty program for a failed glyph.
  const failedGlyph = '      } catch {\n        warn(`Type3 font resource "${key}" is not available.`);\n        charProcOperatorList.set(key, new OperatorList().getIR());';
  source = replaceOnce(source, failedGlyph, '      } catch (error) {\n        warn(`Type3 font resource "${key}" is not available.`);\n' +
    '        const missedGlyph = new OperatorList();\n' +
    `        if (error?.fellowEraImageLimit) missedGlyph.addOp(OPS.markPoint, [${marker}, true]);\n` +
    '        charProcOperatorList.set(key, missedGlyph.getIR());');
  const pageList = '      const opList = new OperatorList(intent, sink);';
  return replaceOnce(source, pageList, pageList + `\n      opList.addOp(OPS.markPoint, [${marker}, false]);`);
}

function observeImageLimits(source) {
  // The probe belongs to one canvas render. It follows nested graphics and works with a cached page operator list.
  const edits = [
    ['    operationsFilter = null\n  }) {\n    this._stats?.time("Overall");',
      '    operationsFilter = null,\n    onImageLimit = null\n  }) {\n    this._stats?.time("Overall");'],
    ['        partialFrames,\n        recordForDebugger\n', '        partialFrames,\n        recordForDebugger,\n        onImageLimit\n'],
    ['      rendererWorker: this._transport.rendererWorker,',
      '      rendererWorker: onImageLimit ? null : this._transport.rendererWorker,'],
    ['        optionalContentConfig\n      }, this.annotationCanvasMap, this.pageColors, dependencyTracker, imagesTracker);',
      '        optionalContentConfig, onImageLimit: this.params.onImageLimit\n      }, this.annotationCanvasMap, this.pageColors, dependencyTracker, imagesTracker);'],
    ['    markedContentStack = null,\n    pixelRatio = OutputScale.pixelRatio',
      '    markedContentStack = null,\n    onImageLimit,\n    pixelRatio = OutputScale.pixelRatio'],
    ['    this.optionalContentConfig = optionalContentConfig;\n    this.pixelRatio',
      '    this.optionalContentConfig = optionalContentConfig;\n    this.onImageLimit = onImageLimit;\n    this.pixelRatio'],
    ['          markedContentStack: this.markedContentStack,',
      '          markedContentStack: this.markedContentStack,\n          onImageLimit: this.onImageLimit,'],
    ['  markPoint(opIdx, tag) {}', `  markPoint(opIdx, tag, omitted) {
    if (this.onImageLimit && tag === ${marker} && this.isContentVisible()) this.onImageLimit(omitted);
  }`],
  ];
  for (const [anchor, replacement] of edits) source = replaceOnce(source, anchor, replacement);
  return source;
}

export function reportPdfJsImageLimit() {
  return {
    name: 'pdfjs-image-limit',
    enforce: 'pre',
    transform(source, id) {
      if (id.includes('?worker&url')) return;
      const file = id.replaceAll('\\', '/').split('?')[0];
      if (/\/pdfjs-dist\/(?:legacy\/)?build\/pdf\.worker\.mjs$/u.test(file)) return traceImageLimits(source);
      if (/\/pdfjs-dist\/(?:legacy\/)?build\/pdf\.mjs$/u.test(file)) return observeImageLimits(source);
    },
  };
}
