export const pipelineSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="240" viewBox="0 0 560 240">
  <defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
    <path d="M0 0L10 5L0 10Z" fill="#31526c"/>
  </marker></defs>
  <style>g.workflow > .node { stroke:#31526c; stroke-width:3; stroke-dasharray:7 4 }
    #review-caption { fill:#17384b }</style>
  <g class="workflow" transform="translate(30,30)">
    <rect id="sample-box" class="node" x="10" y="32" width="155" height="76" rx="8" fill="rgb(212 232 248)"/>
    <text x="87.5" y="77" text-anchor="middle" fill="#17384b" font-weight="bold" font-size="21">样本 A</text>
    <path d="M10 164 c24-63 94 60 155-10" fill="none" stroke="#b65740" stroke-width="4"/>
    <path d="M165 70H280" fill="none" stroke="#31526c" stroke-width="3" marker-end="url(#arrow)"/>
    <rect id="review-box" x="280" y="33" width="140" height="76" fill="#e2f3e5" stroke="#31526c" stroke-width="3"/>
    <text id="review-caption" x="350" y="77" text-anchor="middle" font-size="20">Review</text>
  </g>
</svg>`;

export const referencedSvg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
  width="600" height="300" viewBox="-10 -5 300 150" color="#246b67">
  <defs>
    <symbol id="mark" viewBox="0 0 20 20">
      <circle cx="10" cy="10" r="9" fill="currentColor"/>
      <path d="m6 10 3 2 5-5" fill="none" stroke="white" stroke-width="1.2"/>
    </symbol>
    <g id="cycle"><use href="#cycle"/></g>
    <linearGradient id="shift"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient>
  </defs>
  <use xlink:href="#mark" x="12" y="8" width="20" height="20"/>
  <use href="#mark" x="46" y="8" width="20" height="20" color="#123456"/>
  <use href="#cycle"/>
  <g transform="translate(80,10) rotate(12,20,10)">
    <path d="M0 12a11 7 18 0 1 25 3A12 7 17 1 1 0 12z" fill="url(#shift)" stroke="#345"/>
  </g>
  <text x="110" y="58" font-size="12" fill="#123456">
    <tspan x="110" y="58">Révision</tspan>
    <tspan x="110" dy="15" font-weight="bold">中文</tspan>
    <tspan x="110" dy="15">العربية</tspan>
  </text>
  <path d="M50 42Q65 31 80 42t30 0" stroke="#408757" fill="none"/>
  <image href="https://svg-external.invalid/photo.png" x="43" y="80" width="34" height="20"/>
  <foreignObject x="0" y="70" width="25" height="20"><div xmlns="http://www.w3.org/1999/xhtml">Local sample</div></foreignObject>
  <rect x="215" y="15" width="35" height="25" opacity="0.5" fill="#345" stroke="#fff"/>
  <rect x="5" y="10" width="5" height="5" display="none"/>
</svg>`;

export const rasterSampleSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="180" height="110" viewBox="0 0 180 110">
  <defs><image id="pixel" width="24" height="24" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII="/></defs>
  <use href="#pixel" x="25" y="20"/><use href="#pixel" x="65" y="20"/>
  <text x="30" y="80">Native label</text>
</svg>`;

export const imageOnlySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="70" height="40">
  <foreignObject width="70" height="40"><div xmlns="http://www.w3.org/1999/xhtml"
    style="width:70px;height:40px;background:#b62452">Local artwork</div></foreignObject></svg>`;
