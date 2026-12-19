import { useActivityName } from '../shared/use-activity-name.js';
import { useLanguage } from '../shared/locale.jsx';
import { sizeLabel } from '../shared/file-size.js';

// Only report bundled assets. Project paths, attachment names and URLs never
// belong in the transfer details. The progress bar keeps its own live sample.
export function TransferDetails({ progress }) {
  const { locale } = useLanguage();
  const { assetNames, value, max } = progress ?? {};
  const names = assetNames?.join(' + ');
  const bytes = value > 0 ? sizeLabel(value, locale) + (max ? ' / ' + sizeLabel(max, locale) : '') :
    max ? sizeLabel(max, locale) : '';
  const display = useActivityName(names ? names + (bytes ? ' · ' + bytes : '') : '');
  return display ? <bdi className="latex-transfer-details" dir="ltr">{display}</bdi> : null;
}
