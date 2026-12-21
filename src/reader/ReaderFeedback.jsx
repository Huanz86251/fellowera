import { FileWarning } from 'lucide-react';
import { limits } from '../data/json.js';
import { batchEditLimit } from '../data/operations.js';
import { useLanguage } from '../shared/locale.jsx';
import { excelCellTextLimit } from '../shared/tabular.js';
import { sizeLabel } from '../shared/ui.jsx';
import { StructuredDiagnostic } from './StructuredDiagnostic.jsx';
import { recordLabel } from './value.jsx';

function depthMessage(t) {
  return t('这份 JSON 的嵌套超过了 {count} 层的处理上限。请单独打开较小的分支。',
    'This JSON exceeds the nesting limit of {count} levels. Open a smaller branch separately.', { count: limits.jsonDepth });
}

function issueMessage(issue, t, formatNumber, locale, details) {
  switch (issue) {
    case 'path-pointer': return t('在 JSON Pointer 中，用 ~0 表示 ~，用 ~1 表示 /。', 'Use ~0 for ~ and ~1 for / in a JSON Pointer.');
    case 'path-syntax': return t('请输入类似 $.status、$["field.name"] 或 /status 的路径。', 'Use a path like $.status, $["field.name"], or /status.');
    case 'path-single': return t('请输入只定位一个字段或条目的路径。', 'Use a path that selects one field or item.');
    case 'path-missing': return t('当前内容中没有这个路径。', 'That path does not exist.');
    case 'record-unreadable': return t('这行没有可定位的 JSON 字段。', 'This line has no JSON fields.');
    case 'record-missing': return t('该行不在文件中，或已被移除。', 'That line is outside the file or has been removed.');
    case 'filter-number': return t('这个比较条件需要有效的 JSON 数字。', 'Enter a valid JSON number for this comparison.');
    case 'filter-count': return t('最多可用五个筛选条件。', 'Use at most five filter conditions.');
    case 'filter-depth': return t('筛选路径最多支持 40 层。', 'Filter paths support up to 40 levels.');
    case 'sort-jsonl':
    case 'sort-records': return t('请选择 JSON 对象数组或 JSONL 文件，以便按字段排序。', 'Choose a JSON object array or a JSONL file to sort records.');
    case 'sort-count': return t('请先将记录筛选到 100 万条以内，再按字段排序。', 'Filter to one million records or fewer before sorting by a field.');
    case 'sort-size': return t('用于排序的值过大。请减少记录数或选择内容较短的字段。', 'The sort values are too large. Filter to fewer records or choose a shorter field.');
    case 'export-order-stale': return t('记录怎么排', 'Choose a record order');
    case 'draft-json': return t('草稿不是有效的 JSON。请修正语法后重试。', 'The draft is not valid JSON. Correct its syntax and try again.');
    case 'draft-number': return t('请输入有效的数字。', 'Enter a valid number.');
    case 'draft-type': return t('这段内容的类型已经改变，可以继续用 JSON 编辑。', 'This draft uses a different type. Continue editing it as JSON.');
    case 'draft-size': return t('编辑值最多可有 {count} 个字符。请选择更小的内容。', 'Editable values can contain up to {count} characters. Choose a smaller selection.',
      { count: formatNumber(limits.editChars) });
    case 'field-exists': return t('该字段名已存在。', 'That field name already exists.');
    case 'field-unchanged': return t('请输入不同的字段名。', 'Enter a different field name.');
    case 'record-edit-unreadable': return t('编辑记录的字段前，请先修复整行 JSON。', 'Repair the full JSON line before editing its fields.');
    case 'record-edit-size': return t('编辑后的行不能超过 {size}。', 'The edited line cannot exceed {size}.', { size: sizeLabel(limits.lineBytes, locale, { exact: true }) });
    case 'json-array-item-size': return t('每个数组项最多可有 {size} 的 UTF-8 源文本，包含两侧空白。',
      'An array item can contain up to {size} of UTF-8 source text, including surrounding whitespace.',
      { size: sizeLabel(limits.arrayItemSourceBytes, locale, { exact: true }) });
    case 'jsonl-output-record-size': return t('转换后的 JSONL 记录最多为 {size}，包含换行符。',
      'A converted JSONL record can contain up to {size}, including its line ending.',
      { size: sizeLabel(limits.lineBytes, locale, { exact: true }) });
    case 'record-index-limit': return t('文件最多可包含 {count} 条记录。', 'The file can contain up to {count} records.', { count: formatNumber(limits.lineCount) });
    case 'json-depth': return depthMessage(t);
    case 'json-intake-size': return t('单个 JSON 文件最大为 {size}。逐行记录请用 JSONL 打开。', 'A JSON file can be up to {size}. Open line-delimited records as JSONL.',
      { size: sizeLabel(limits.jsonBytes, locale, { exact: true }) });
    case 'structured-detect': return t('无法识别格式。请明确选择 JSON 或 JSONL。', 'The format could not be detected. Choose JSON or JSONL explicitly.');
    case 'batch-count': return t('本次批量修改至少涉及 {count} 处，超过 {limit} 处上限。请缩小范围后再应用。',
      'This batch would change at least {count} values, exceeding the limit of {limit}. Narrow the scope to apply the edits.',
      { count: formatNumber(details?.count ?? batchEditLimit + 1), limit: formatNumber(details?.limit ?? batchEditLimit) });
    case 'batch-size': return t('本次批量修改超过撤销记录的大小上限。请缩小范围后再应用。',
      'This batch exceeds the undo storage limit. Narrow the scope to apply the edits.');
    case 'batch-field': return t('请选择要更新的现有字段。', 'Choose an existing field to update.');
    case 'batch-text': return t('请输入要替换的准确文字。', 'Enter the exact text to replace.');
    case 'batch-filter': return t('请先筛选记录，再使用筛选结果。', 'Run a filter before using its results.');
    case 'batch-preview': return t('请重新预览，再应用修改。', 'Preview these changes again before applying them.');
    case 'export-selection': return t('请选中有效的 JSON 后再排版。', 'Select valid JSON before formatting it.');
    case 'export-columns-empty': return t('请至少选择一列作为导出内容。', 'Choose at least one column to export.');
    case 'export-columns-limit': return t('导出最多支持 32 列。', 'Select up to 32 columns to export.');
    case 'export-unpaired-surrogate': return t('此次转换无法保留未配对的 UTF-16 代理码元。请选择其他列，或导出为 JSON 或 JSONL。',
      'This conversion cannot preserve an unpaired UTF-16 surrogate. Choose different columns or export as JSON or JSONL.');
    case 'sheet-xlsx-cell-text-limit': return t('Excel 单元格最多可包含 {count} 个字符。要保留更长的值，请导出 CSV 或 JSONL。',
      'An Excel cell can contain up to {count} characters. Export CSV or JSONL to keep longer values.',
      { count: formatNumber(excelCellTextLimit) });
    case 'export-size': return t('转换后的文件过大。请减少导出内容，或下载原格式的副本。', 'The converted file is too large. Export less content or download a copy in the original format.');
    case 'xml-syntax':
    case 'xml-doctype': return xmlIssueMessage(issue, t);
    default: return null;
  }
}

export function ReaderFailure({ error, fallback }) {
  const { t, formatNumber, locale } = useLanguage();
  if (error.issue === 'json-intake-encoding') return <EncodingFailure encoding={error.details?.encoding} />;
  const message = issueMessage(error.issue, t, formatNumber, locale, error.details);
  const location = (error.issue === 'export-unpaired-surrogate' || error.issue === 'jsonl-output-record-size') && error.details;
  const label = location?.heading ? t('列标题', 'Column heading') :
    location?.row !== undefined ? recordLabel(location.row, t, formatNumber) : null;
  return <><p>{message ?? fallback ?? t('文件打开失败', 'Could not open file')}</p>
    {(label || location?.path !== undefined) && <p>{label}
      {location?.path !== undefined && <>{label && ' · '}<bdi dir="ltr"><code>{location.path}</code></bdi></>}
    </p>}
    {(!message || error.issue === 'draft-json') && error.message && <StructuredDiagnostic message={error.message} />}</>;
}

export function EncodingFailure({ encoding }) {
  const { t } = useLanguage();
  return <p>{t('无法用所选编码读取原文件。', 'The original file could not be decoded with this encoding.')}
    {encoding && <> <bdi dir="ltr" style={{ whiteSpace: 'nowrap' }}>(<code>{encoding}</code>)</bdi></>}</p>;
}

export function xmlIssueMessage(issue, t) {
  return issue === 'xml-doctype' ? t('此 XML 含文档类型声明，可在 JSON 文本中查看。', 'This XML uses a document type declaration. Read it in the JSON text view.') :
    t('这段 XML 格式有误，请检查标签和属性。', 'This XML is not well-formed. Check its tags and attributes.');
}

export function DuplicateKeyDetails({ duplicates }) {
  const { t, formatNumber } = useLanguage();
  return <>
    <p>{t('发现 {count} 处值不同的重复字段，查看器显示每个字段最后一次出现的值。',
      'Found {count} conflicting duplicate fields. The viewer shows the last value for each field.', { count: formatNumber(duplicates.count) })}</p>
    <p>{t('第一处在第 {line} 行第 {column} 列。', 'The first is at line {line}, column {column}.', {
      line: formatNumber(duplicates.line), column: formatNumber(duplicates.column),
    })} <bdi dir="ltr"><code>{JSON.stringify(duplicates.key)}</code></bdi></p>
  </>;
}

function syntaxMessage(kind, t) {
  switch (kind) {
    case 'comma': return t('此处前面缺少逗号。', 'A comma is missing before this position.');
    case 'colon': return t('字段名后缺少冒号。', 'A colon is missing after the field name.');
    case 'trailing-comma': return t('最后一项后多了逗号。', 'There is an extra comma after the last item.');
    case 'quoted-key': return t('请用英文双引号括起字段名。', 'Enclose field names in double quotes.');
    case 'value': return t('此处需要有效的 JSON 值。', 'A valid JSON value is required here.');
    case 'line-end': return t('这一行的 JSON 内容不完整。', 'This line ends before the JSON value is complete.');
    case 'end': return t('文件在 JSON 内容完成前结束。', 'The file ended before the JSON was complete.');
    case 'string': return t('请检查文字两端的引号。', 'Check that the text is enclosed in matching quotation marks.');
    default: return t('请检查此处的 JSON 语法。', 'Check the JSON syntax at this position.');
  }
}

export function JsonSyntaxNotice({ details }) {
  const { t, formatNumber } = useLanguage();
  return <p className="json-syntax-notice">{t('第 {line} 行，第 {column} 列。', 'Line {line}, column {column}.', {
    line: formatNumber(details.line), column: formatNumber(details.column),
  })} {syntaxMessage(details.kind, t)}
    {details.key && <> <bdi dir="ltr"><code><mark>{details.key}</mark> → {JSON.stringify(details.key)}</code></bdi></>}
  </p>;
}

export function RecordNotice({ details }) {
  const { t } = useLanguage();
  const message = recordMessage(details.issue, t);
  return <>
    <p className="inline-error" role="status"><FileWarning size={17} />{message}</p>
    {details.syntax && <JsonSyntaxNotice details={details.syntax} />}
    {details.issue === 'record-syntax' && details.message && <StructuredDiagnostic message={details.message} />}
  </>;
}

export function recordMessage(issue, t) {
  switch (issue) {
    case 'record-encoding': return t('这行含有无效的 UTF-8 字节。', 'This line contains invalid UTF-8 bytes.');
    case 'record-blank': return t('这行为空，或只包含空白字符。', 'This line is empty or contains only whitespace.');
    case 'record-bom': return t('UTF-8 字节顺序标记只能出现在文件开头。', 'The UTF-8 byte-order mark is only allowed at the start of the file.');
    case 'json-depth': return depthMessage(t);
    case 'record-size': return t('这行超出了 8 MiB 的解析上限。', 'This line exceeds the 8 MiB parsing limit.');
    default: return t('这行不是有效的 JSON。', 'This line is not valid JSON.');
  }
}

export function RecordExcerpt() {
  const { t, locale } = useLanguage();
  return t('正在预览此记录开头的 {size}。', 'Showing the first {size} of the record.',
    { size: sizeLabel(limits.linePreviewBytes, locale, { exact: true }) });
}
