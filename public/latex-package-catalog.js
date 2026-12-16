const catalog = document.getElementById('package-catalog');
const searchName = document.getElementById('catalog-name');
const searchEngine = document.getElementById('catalog-engine');
const searchResult = document.getElementById('catalog-result');
const searchStatus = document.getElementById('catalog-status');
const clear = document.getElementById('catalog-clear');
const sections = Array.from(document.querySelectorAll('#package-results section'), section => ({
  element: section,
  engine: section.getAttribute('aria-labelledby'),
  samples: Array.from(section.querySelectorAll('tbody tr'), row => ({
    element: row,
    name: row.querySelector('th code').textContent.toLowerCase(),
    kind: row.dataset.kind,
    outcome: row.dataset.outcome,
  })),
}));
const formatNumber = new Intl.NumberFormat(document.documentElement.lang);
const total = formatNumber.format(sections.reduce((sum, { samples }) => sum + samples.length, 0));

function filterSamples() {
  const query = searchName.value.trim().split(/[\\/]/u).at(-1).toLowerCase();
  const engine = searchEngine.value;
  const result = searchResult.value;
  const file = /^(.*)\.(sty|cls)$/u.exec(query);
  let count = 0;
  for (const section of sections) {
    const matchingEngine = !engine || section.engine === engine;
    let sectionCount = 0;
    for (const sample of section.samples) {
      const matchingName = file ? sample.name === file[1] && (file[2] === 'cls') === (sample.kind === 'class')
        : sample.name.includes(query);
      const visible = matchingEngine && matchingName && (!result || sample.outcome === result);
      sample.element.hidden = !visible;
      sectionCount += Number(visible);
    }
    section.element.hidden = sectionCount === 0;
    count += sectionCount;
  }
  searchStatus.textContent = count ? searchStatus.dataset.count.replace('{count}', formatNumber.format(count)).replace('{total}', total)
    : searchStatus.dataset.empty;
  clear.disabled = !searchName.value && !engine && !result;
}

function readCatalogLink() {
  const parameters = new URLSearchParams(location.hash.slice(1));
  searchName.value = parameters.get('package') ?? '';
  filterSamples();
}

searchName.addEventListener('input', filterSamples);
searchEngine.addEventListener('change', filterSamples);
searchResult.addEventListener('change', filterSamples);
clear.addEventListener('click', () => {
  searchName.value = '';
  searchEngine.value = '';
  searchResult.value = '';
  // Clearing a diagnostic link should also restore the full catalog on reload.
  if (new URLSearchParams(location.hash.slice(1)).has('package')) history.replaceState(null, '', location.pathname + location.search);
  filterSamples();
  searchName.focus();
});
window.addEventListener('hashchange', readCatalogLink);
readCatalogLink();
catalog.hidden = false;
document.getElementById('catalog-fallback').hidden = true;
