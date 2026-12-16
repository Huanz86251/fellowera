import { useState } from 'react';
import { CircleAlert, CircleHelp, LocateFixed, ShieldCheck } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { certificationLabels, reviewVerdictLabels, signatureChangeLabel, signatureChangeValue } from './signature-review-labels.js';

export function SignatureLocations({ places, label, show }) {
  const { t, formatNumber } = useLanguage();
  const [limit, setLimit] = useState(4);
  if (!places?.length) return null;
  return <div className="signature-locations">
    {places.slice(0, limit).map((place, index) => {
      const page = t('第 {page} 页', 'Page {page}', { page: formatNumber(place.page) });
      const duplicate = places.some((other, i) => i !== index && other.page === place.page);
      const position = duplicate ? page + ' · ' + formatNumber(1 + places.slice(0, index).filter((item) => item.page === place.page).length) : page;
      return <Button key={place.page + ':' + (place.id ?? 'page')} icon={LocateFixed}
        aria-label={t('定位 {label}，{position}', 'Locate {label}, {position}', { label, position })}
        onClick={() => show({ ...place, label })}>{position}</Button>;
    })}
    {places.length > limit && <Button onClick={() => setLimit(limit + 4)}>{t('显示更多位置', 'Show more locations')}</Button>}
  </div>;
}

function Change({ row, show }) {
  const { t } = useLanguage();
  const label = t(...signatureChangeLabel(row));
  return <li className="signature-change" data-verdict={row.verdict}>
    <div className="signature-change-heading">
      <strong dir="auto">{row.title || label}</strong>
      {row.title && <span>{label}</span>}
      {row.verdict === 'forbidden' && <span className="signature-change-status">{t('超出签名权限', 'Outside signature permissions')}</span>}
      {row.verdict === 'indeterminate' && <span className="signature-change-status">{t('待确认', 'Unconfirmed')}</span>}
    </div>
    {row.signer && <p dir="auto">{row.signer}</p>}
    {row.detail && <p dir="auto">{row.detail}</p>}
    {row.values && <dl className="signature-change-values">
      <div><dt>{t('修改前', 'Before')}</dt><dd dir="auto">{signatureChangeValue(row, row.values[0], t)}</dd></div>
      <div><dt>{t('修改后', 'After')}</dt><dd dir="auto">{signatureChangeValue(row, row.values[1], t)}</dd></div>
    </dl>}
    <SignatureLocations places={row.places} label={row.title || label} show={show} />
  </li>;
}

function ChangeRevision({ revision, show }) {
  const { t, formatNumber } = useLanguage();
  const [limit, setLimit] = useState(6);
  return <section className="signature-change-revision">
    <h5>{t('文件版本 {number}', 'File revision {number}', { number: formatNumber(revision.number) })}</h5>
    <ul className="signature-change-list">{revision.rows.slice(0, limit).map((row) => <Change key={row.id} row={row} show={show} />)}</ul>
    {revision.unexplained > 0 && <p className="signature-review-detail">
      {t('此版本还有无法定位到页面或字段的改动。', 'This revision includes changes without a confirmed page or field location.')}</p>}
    {!revision.rows.length && !revision.unexplained && <p className="signature-review-detail">
      {t('未发现需要定位的页面或字段改动。', 'No page or field changes to locate.')}</p>}
    {revision.rows.length > limit && <Button onClick={() => setLimit(limit + 6)}>{t('显示更多改动', 'Show more changes')}</Button>}
  </section>;
}

export function SignedChangeReview({ entry, show, later, pending, limited }) {
  const { t } = useLanguage();
  const [limit, setLimit] = useState(4);
  const certification = certificationLabels[entry?.certification];
  const assessment = entry?.review;
  const verdict = assessment?.verdict ?? 'unknown';
  const Icon = verdict === 'unknown' ? CircleHelp : verdict === 'forbidden' ? CircleAlert : ShieldCheck;
  const revisions = assessment?.revisions ?? [];
  const showDetails = verdict === 'forbidden' || (revisions.length === 1 && revisions[0].rows.length <= 3);
  return <>
    {certification && <p className="signature-certification">{t(...certification)}</p>}
    {later && !pending && <section className="signature-change-review" data-verdict={verdict}>
      <h4><Icon size={17} aria-hidden="true" />{t(...reviewVerdictLabels[verdict])}</h4>
      {verdict === 'unknown' && <p>{limited ? t('文件超出本地签后检查的大小上限。', 'This file is too large for local revision review.') :
        t('可以对比已验证的签署版本和当前版本。', 'You can compare the verified signed revision with the current PDF.')}</p>}
      {revisions.length > 0 && <details open={showDetails || undefined}>
        <summary>{t('查看各版本改动', 'Review changes by revision')}</summary>
        {revisions.slice(0, limit).map((revision) => <ChangeRevision key={revision.number} revision={revision} show={show} />)}
        {revisions.length > limit && <Button onClick={() => setLimit(limit + 4)}>{t('显示更多版本', 'Show more revisions')}</Button>}
      </details>}
    </section>}
  </>;
}
