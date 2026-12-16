import { rasterLines } from './raster-lines.js';
import { suggestRuledTableMerges } from './table-merge-boundaries.js';
import { tableRuleAreas, tableRules } from './table-grid.js';

self.onmessage = ({ data: { id, action, payload: { pixels, width, height, scale, reviewRegions } } }) => {
  try {
    const multiple = action === 'areas';
    if (width < 16 || height < 16) { self.postMessage({ id, value: multiple ? [] : null }); return; }
    if (width * height > 2_100_000) throw new Error('The table preview exceeds the detection size limit.');
    const { gray, horizontal, vertical } = rasterLines(pixels, width, height, scale, { shadedRules: true });
    const analyze = multiple ? tableRuleAreas : tableRules;
    const value = analyze(horizontal, vertical, width, height, scale);
    // Reviews analyze one drawn region. Keep the ordinary extraction payload compact.
    if (value && !multiple && reviewRegions) {
      value.mergeSuggestions = suggestRuledTableMerges(value, { gray, width, height, scale, regions: reviewRegions });
    }
    self.postMessage({ id, value });
  } catch (error) {
    self.postMessage({ id, error: { name: error.name, message: error.message } });
  }
};
