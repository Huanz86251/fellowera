export function materialFill({ stops, opacity }) {
  const alpha = opacity < 1 ? `<a:alpha val="${Math.round(opacity * 100_000)}"/>` : '';
  const colors = stops.map(([offset, color]) =>
    `<a:gs pos="${Math.round(offset * 100_000)}"><a:srgbClr val="${color.slice(1).toUpperCase()}">${alpha}</a:srgbClr></a:gs>`).join('');
  return `<a:gradFill rotWithShape="1"><a:gsLst>${colors}</a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>`;
}

export function arrowMotionPath(points, scale, { width, height }) {
  const [x, y] = points[0];
  const normalized = points.slice(1).map(([nextX, nextY]) =>
    `L ${Number(((nextX - x) * scale / width).toFixed(8))} ${Number(((nextY - y) * scale / height).toFixed(8))}`);
  return ['M 0 0', ...normalized, 'E'].join(' ');
}

export function slideMotion(motions) {
  if (!motions.length) return '';
  // The main sequence starts every light with the slide. Both motion coordinates are relative to the slide size.
  const animations = motions.map(({ id, path, duration }, index) => `<p:par>
    <p:cTn id="${5 + 2 * index}" presetID="63" presetClass="path" presetSubtype="0" repeatCount="indefinite" fill="hold" grpId="0" nodeType="withEffect">
      <p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>
        <p:animMotion origin="layout" path="${path}" pathEditMode="relative" ptsTypes="">
          <p:cBhvr><p:cTn id="${6 + 2 * index}" dur="${duration}" fill="hold"/>
            <p:tgtEl><p:spTgt spid="${id}"/></p:tgtEl><p:attrNameLst><p:attrName>ppt_x</p:attrName><p:attrName>ppt_y</p:attrName></p:attrNameLst>
          </p:cBhvr>
        </p:animMotion>
      </p:childTnLst>
    </p:cTn></p:par>`).join('');
  const builds = motions.map(({ id }) => `<p:bldP spid="${id}" grpId="0" animBg="1"/>`).join('');
  return `<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>
    <p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst><p:par>
      <p:cTn id="3" fill="hold"><p:stCondLst><p:cond delay="indefinite"/>
        <p:cond evt="onBegin" delay="0"><p:tn val="2"/></p:cond></p:stCondLst><p:childTnLst>
        <p:par><p:cTn id="4" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>
          ${animations}
        </p:childTnLst></p:cTn></p:par>
      </p:childTnLst></p:cTn>
    </p:par></p:childTnLst></p:cTn>
    <p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst>
    <p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq>
  </p:childTnLst></p:cTn></p:par></p:tnLst><p:bldLst>${builds}</p:bldLst></p:timing>`;
}
