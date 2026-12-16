import { useLanguage } from '../shared/locale.jsx';

export function WorksheetCells({ cells, title }) {
  const { t } = useLanguage();
  const label = title ?? t('要共享的单元格', 'Cells to share');
  return <div className="latex-cloud-worksheet-scroll" role="region" aria-label={label} tabIndex={0}>
    <table className="latex-cloud-worksheet-table" aria-label={label}>
      <thead><tr><th scope="col">{t('单元格', 'Cell')}</th><th scope="col">{t('值', 'Value')}</th>
        <th scope="col">{t('公式', 'Formula')}</th></tr></thead>
      <tbody>{cells.map(({ address, value, formula, cacheStatus }) => <tr key={address}>
        <th scope="row"><bdi dir="ltr">{address}</bdi></th>
        <td>{cacheStatus === 'withheld' ? t('未共享', 'Withheld') :
          value == null ? formula ? t('没有保存的值', 'No saved value') : t('空白', 'Blank') :
            value === '' ? t('空文本', 'Empty text') : <bdi>{String(value)}</bdi>}
          {cacheStatus === 'present' && <small>{t('已保存的值', 'Stored value')}</small>}</td>
        <td>{formula && <code dir="ltr">{formula}</code>}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}
