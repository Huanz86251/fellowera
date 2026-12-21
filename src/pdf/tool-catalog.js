import { pdfWorkspaceIntent, searchTask } from '../app/search-tasks.js';
import { toolPages } from '../app/tool-pages.js';
import { prepareToolQuery, scoreToolNames } from '../shared/tool-search.js';

export const pdfToolGroups = {
  organize: ['阅读与整理', 'Read & organize'],
  edit: ['编辑与表单', 'Edit & forms'],
  review: ['审阅与签名', 'Review & sign'],
  privacy: ['隐私与保护', 'Privacy & protection'],
  export: ['导出与分享', 'Export & share'],
};
export const pdfToolRestriction = ['此 PDF 的权限限制了这个工具', 'Restricted by this PDF’s permissions'];
export const encryptedPdfToolRestriction = ['此工具需要未加密的 PDF 副本', 'This tool requires an unencrypted PDF copy'];
export const batchCompressionTitle = ['压缩多份 PDF', 'Compress multiple PDFs'];
export const mergePdfTitle = ['合并 PDF', 'Merge PDFs'];
export const pdfPasswordTitle = ['PDF 密码保护', 'PDF password protection'];
export const removePasswordTitle = ['移除 PDF 密码', 'Remove PDF password'];
export const batchNumberingTitle = ['多份 PDF 连续编号', 'Number multiple PDFs'];
export const formResponsesTitle = ['表单汇总到 Excel', 'Collect form responses'];
export const batchFillTitle = ['从表格批量填 PDF', 'Fill PDF from spreadsheet'];
export const pageImageExportTitle = ['PDF 转图片', 'PDF to images'];
export const photoPdfTitle = ['照片整理成 PDF', 'Photos to PDF'];
export const embeddedImagesTitle = ['提取内嵌图片', 'Extract embedded images'];
export const embeddedImageRestrictions = {
  permission: ['这份 PDF 限制内容提取。', 'This PDF restricts content extraction.'],
  size: ['请选择不超过 64 MiB 的 PDF 来提取内嵌图片。', 'Choose a PDF up to 64 MiB to extract embedded images.'],
  encrypted: encryptedPdfToolRestriction,
  signed: ['暂不支持从已签名的 PDF 提取内嵌图片。', 'Embedded image extraction is unavailable for signed PDFs.'],
};
export const pdfReviewExchangeTitle = ['导入或导出批注', 'Import or export comments'];
export const pdfAttachmentsTitle = ['PDF 附件', 'PDF attachments'];
export const pdfLinkEditTitle = ['编辑 PDF 链接', 'Edit PDF links'];
export const findWebAddressesTitle = ['查找网址', 'Find web addresses'];
export const printedWebAddressQueries = [
  '把 PDF 里已有的网址变成可点击链接|从 PDF 页面的网址创建链接',
  'make existing URLs clickable in a PDF|create links from URLs on a PDF page',
];
export const pdfContentsTitle = ['生成目录页', 'Create contents pages'];
export const pageSizeTitle = ['调整 PDF 纸张尺寸', 'Resize PDF pages'];
export const pageCropTitle = ['裁切 PDF 页面', 'Crop PDF pages'];
export const bookletTitle = ['制作 PDF 小册子', 'Create a booklet PDF'];
export const bookletRestriction = ['小册子需要可打印、未加密且允许复制和组装页面的 PDF。',
  'Booklet PDFs require a printable, unencrypted source that allows copying and page assembly.'];
export const blankPagesTitle = ['查找 PDF 空白页', 'Find blank PDF pages'];
export const duplicatePagesTitle = ['查找 PDF 重复页', 'Find repeated PDF pages'];
export const cleanupTitle = ['移除水印与清理页面', 'Remove watermarks and clean up'];
export const watermarkTitle = ['添加或编辑 PDF 水印', 'Add or edit PDF watermarks'];
export const existingTableTitle = ['编辑 PDF 原有表格', 'Edit an existing PDF table'];
export const batchReplaceTitle = ['跨页查找与替换', 'Find and replace across pages'];
export const headingBookmarksTitle = ['从标题生成书签', 'Create bookmarks from headings'];
export const printedBookmarksTitle = ['从纸面目录生成书签', 'Create bookmarks from a contents page'];
export const bookmarkTransferTitle = ['迁移或导出书签', 'Transfer or export bookmarks'];
export const downloadSelectedPagesLabel = ['下载所选页面', 'Download selected pages'];
export const splitByBookmarksLabel = ['按顶层书签', 'By top-level bookmarks'];
const signedEditReasons = {
  checking: ['正在核对签名与编辑权限', 'Checking signatures and editing permissions'],
  integrity: ['签名校验失败。建议先核对原件。', 'Signature verification failed. Check the original before editing.'],
  'existing-changes': ['无法确认已有修订符合签名权限', 'Earlier revisions could not be confirmed against the signature permissions'],
  'no-changes': ['签署人禁止修改此 PDF', 'The certifying signer did not allow changes'],
  unsupported: ['无法核对这份 PDF 的签名权限', 'Editing permissions could not be confirmed for this signed PDF'],
  limited: ['签名权限限制了此工具', 'Restricted by the signature permissions'],
  rewrite: ['此工具会改写已签名的 PDF', 'This tool would rewrite the signed PDF'],
};

export const signedEditRestriction = (policy, rewrites = false) => signedEditReasons[policy?.issue ?? (rewrites ? 'rewrite' : 'limited')];

export function signedEditMessage(policy) {
  if (policy.issue) return signedEditRestriction(policy);
  if (policy.review && policy.editableFields.length) {
    return ['已签名 · 可填写表单和添加批注，保存为新修订版', 'Signed PDF · Fill fields and add comments, then save a new revision'];
  }
  if (policy.review) return ['已签名 · 可添加批注，保存为新修订版', 'Signed PDF · Add comments and save a new revision'];
  if (policy.editableFields.length) return policy.certification ?
    ['已认证 · 可填写表单，保存为新修订版', 'Certified PDF · Fill fields and save a new revision'] :
    ['已签名 · 可填写表单，保存为新修订版', 'Signed PDF · Fill fields and save a new revision'];
  return ['已签名 · 没有可编辑的表单字段', 'Signed PDF · No editable form fields'];
}

// These commands open the existing review tools at a specific mark style.
export const pdfReviewTools = {
  'highlight-text': 'highlight', underline: 'underline', strikeout: 'strikeout', squiggly: 'squiggly', 'sticky-note': 'text',
};
const reviewPermissions = (allowed) => Object.fromEntries(Object.keys(pdfReviewTools).map((id) => [id, allowed]));

const catalog = {
  repair: ['edit', ['修复 PDF', 'Repair PDF'], 'fix damaged PDF|repair corrupted PDF|修復 PDF'],
  edit: ['edit', ['编辑 PDF', 'Edit PDF'], 'open editor|modify pdf|修改文件|打开编辑器'],
  'delete-pages': ['organize', ['删除页面', 'Delete pages'], ''],
  'copy-pages': ['organize', ['复制所选页面', 'Copy selected pages'], ''],
  'rotate-pages': ['organize', ['旋转 90°', 'Rotate 90°'], ''],
  'insert-pages': ['organize', ['从 PDF 选页插入', 'Insert selected PDF pages'], ''],
  'add-blank-page': ['organize', ['加入空白页', 'Add blank page'],
    '添加空白页|插入空白页|新增空白页|加空白页|插入空白頁|新增空白頁|insert blank page|add a blank page|insert a blank page|add blank pages|insert blank pages|new blank page'],
  'merge-pdf': ['organize', mergePdfTitle, 'merge pdf|merge files|join PDFs|combine pdf|append another PDF|合并文件|合併 PDF|拼接 PDF', ['合并 PDF', 'Combine PDFs'], ['merge PDF|merge PDFs|combine PDFs|合并 PDF']],
  'organize-pages': ['organize', ['整理页面', 'Organize pages'], 'rearrange pages|reorder pages|move pages|rotate pages|turn an upside down page|delete pages|copy selected pages|duplicate selected pages|insert pages from PDF|combine selected PDF pages|merge PDFs|调整页序|换页顺序|重新排序|旋转页面|旋转页|页是倒着的|页面倒着|删除页面|整理页码|移动页面|复制页面|从 PDF 选页插入|合并所选页面|合并 PDF'],
  'blank-pages': ['organize', blankPagesTitle, 'remove blank pages|delete blank pages|find empty pages|remove empty pages|duplex scan backs|scan for blank pages|删除空白页|移除空白页|查找空白页|双面扫描空白页|清理空白背面'],
  'duplicate-pages': ['organize', duplicatePagesTitle, 'duplicate pages|find duplicate pages|remove duplicate PDF pages|remove repeated pages|deduplicate PDF pages|matching copies|similar scans|查找重复页|移除重复页|重复页去重|查找相似扫描|识别重复扫描'],
  watermark: ['edit', watermarkTitle, 'watermark|add watermark|edit watermark|update watermark|add text watermark|add image watermark|text watermark|image watermark|watermark selected pages|confidential stamp|加水印|修改水印|移除自建水印|添加图片水印|添加文字水印|文字水印|图片水印|多页水印', ['水印', 'Watermark']],
  'replace-pages': ['organize', ['替换页面', 'Replace pages'], 'replace pdf page|swap pages|replace page contents|replace a PDF page and keep bookmarks|replace scanned page|换页|替换页|更换页面|替换页内容|保留书签'],
  'page-labels': ['organize', ['阅读器页码标签', 'Reader page labels'], 'renumber pages|label pages|page label|roman numeral page labels|change logical page numbering|numbering sections|navigation page labels|navigation page number|目录页标|导航页码|重设页标|重设页码|罗马数字|页码分段'],
  'running-labels': ['organize', ['页眉、页脚与页码', 'Headers, footers and page numbers'], 'add page numbers|number pages|header and footer|running header|footer text|page counter|start numbering after cover|页码|加页码|页眉页脚|跳过封面|编号'],
  'batch-numbering': ['organize', batchNumberingTitle, 'bates|bates numbering|number a batch|continuous page numbering across files|reference number|编号清单|跨文件编号|批量页码|连续编号|证据编号'],
  'word-export': ['export', ['PDF 转 Word', 'PDF to Word'], 'docx|convert to word|turn into word|save as word|editable word|转成word|转为word|转为文档|导出word|转换成word|转成可编辑文档'],
  'image-export': ['export', pageImageExportTitle, 'pdf to png|pdf to jpg|pdf to jpeg|save page as image|export page images|转成图片|导出图片|截图|转成png|转成jpg'],
  'photo-pdf': ['export', photoPdfTitle, ''],
  'embedded-images': ['export', embeddedImagesTitle, 'extract embedded jpeg|extract jpeg images from pdf|save stored jpeg|提取内嵌 jpeg|提取 pdf 原图 jpeg|导出 pdf 内嵌 jpg',
    null, [
      ['从 PDF 提取内嵌 JPEG 图片|单独保存 PDF 中的 JPEG 图片', 'extract stored JPEG from PDF|save one embedded JPEG from PDF'],
      ['从 PDF 提取内嵌图片为透明 PNG|保存一张 PDF 内嵌图片并保留透明度',
        'extract an embedded image as transparent PNG|save one embedded image as a PNG with transparency'],
    ]],
  'verify-signatures': ['review', ['验证 PDF 签名', 'Verify PDF signatures'], 'verify signatures|verify signature|validate certificate|check who signed|check signature|digital signature verification|验签|验证签名|核验签名|验签原件|数字签名|确认签署人',
    null, ['verificar firma|verificar firma digital|validar firma|validar firma digital|comprobar firma']],
  'certificate-sign': ['review', ['使用证书签署', 'Sign with a certificate'], 'sign with certificate|digital certificate signing|certify pdf|sign using a digital id|pfx|p12|pkcs12|证书签署|证书签名|数字证书签署|认证pdf',
    null, [['证书签名', 'Certificate signature'], 'firma digital|firmar digitalmente|firmar con certificado']],
  'table-extract': ['export', ['PDF 转 Excel', 'PDF to Excel'],
    'xlsx|convert to excel|extract tables|spreadsheet|转成excel|转成表格|表格提取|导出excel|导出成excel|转为excel|PDFの表をExcelに変換|表をXLSXに|converter tabelas de PDF para Excel|extrair tabela PDF para Excel'],
  'find-text': ['organize', ['查找 PDF 内容', 'Find in PDF'], 'find text|search text|search document|search wording|look for|ctrl f|cmd f|ctrl k|查找内容|查找关键词|查找关键字|搜索关键词|查找文字|查找文本|查找正文|查找原文|搜索原文|搜原文|找原文|搜索正文|搜正文|搜索文字|搜索文本|找文字|搜尋原文|搜尋內文',
    ['查找 PDF 正文', 'Find text in PDF'], [
      ['搜索 PDF 文字', 'Find PDF text'], ['查找内容', 'Find in document'],
      'ctrl g|cmd g|f3|查找 PDF 原文|查找PDF原文|搜索 PDF 文字|搜索PDF文字|text suchen|rechercher du texte|buscar texto|本文を検索|文字を検索|بحث عن نص',
    ]],
  forms: ['edit', ['填写表单', 'Fill form'], 'fill in form|fill fields|enter form values|fill out|填写字段|填表|填空|输入表单'],
  'form-reset': ['edit', ['恢复表单默认值', 'Restore form defaults'], 'reset form|clear form|reset an answer|restore default answers|重置表单|恢复默认值|清空表单'],
  'form-data': ['edit', ['表单数据', 'Form data'], 'import form data|export form values|fill pdf from json|prefill form|xfdf|reuse field values|导入表单数据|导出表单数据|用JSON填表|复用字段值'],
  'form-responses': ['export', formResponsesTitle, 'collect forms|merge form data|form response spreadsheet|pdf forms to excel|batch export responses|批量表单导出|汇总 PDF 表单|表单转 Excel|合并表单数据'],
  'batch-fill': ['edit', batchFillTitle, 'batch fill pdf|mail merge pdf|excel to pdf form|fill pdf from csv|批量填表|Excel 填 PDF|从表格回填|批量生成表单'],
  compare: ['review', ['比较 PDF 版本', 'Compare PDF versions'], 'diff|compare two files|compare documents|changes between versions|版本对比|对比两个pdf|找版本差异|对比文件'],
  searchable: ['export', ['创建可搜索 PDF', 'Make PDF searchable'], 'ocr|searchable scan|recognize scan text|make scanned pdf searchable|text layer|扫描件识别|搜索扫描件|可搜索副本|扫描转文字|识别扫描'],
  straighten: ['organize', ['校正扫描倾斜', 'Straighten scanned pages'], 'deskew|straighten pdf|straighten scan|fix tilted page|rotate small angle|scan alignment|扫描纠偏|校正倾斜|扶正扫描|小角度旋转|扫描歪斜|扫描歪了|歪了|倾斜'],
  reading: ['organize', ['打开文字阅读', 'Read extracted text'], 'reading mode|reflow|read text|文字阅读|重排文字|阅读模式'],
  'expand-reading-space': ['organize', ['展开阅读区', 'Expand reading area'], 'focus reading|more reading space|hide toolbars|expand reader|专注阅读|扩大阅读区|隐藏顶部栏'],
  'exit-reading-space': ['organize', ['退出展开阅读', 'Exit expanded reading'], 'exit focus mode|restore workspace|show toolbars|退出专注|返回工作区|恢复工具栏'],
  'previous-view': ['organize', ['上一个阅读位置', 'Previous PDF view'], 'back to where I was|return to reading position|go back after link|view history|退回原处|返回刚才的位置|阅读历史'],
  'next-view': ['organize', ['下一个阅读位置', 'Next PDF view'], 'forward in view history|return to link target|next reading position|前进到阅读位置|下一个视图'],
  'view-pages': ['organize', ['查看原始页面', 'View original pages'], 'original layout|page view|查看原页|原始版式'],
  'view-bookmarks': ['organize', ['查看目录', 'Browse bookmarks'], 'outline|bookmarks|existing contents|document outline|目录|书签|看目录|浏览书签|打开书签'],
  'view-thumbnails': ['organize', ['浏览页面缩略图', 'Browse page thumbnails'], 'page previews|page pictures|visual navigation|thumbnail navigation|缩略图|按图翻页|页面预览'],
  'view-layers': ['organize', ['图层', 'Layers'], 'view PDF layers|show layer|hide layer|layer visibility|optional content|OCG|查看 PDF 图层|PDF图层|切换图层|显示图层|隐藏图层'],
  'contents-pages': ['organize', pdfContentsTitle, 'table of contents|print bookmarks|create pdf contents|printable contents|bookmarks to contents|clickable contents page|linked contents|toc|目录页|生成目录|可点击目录|书签生成目录|打印目录'],
  'heading-bookmarks': ['organize', headingBookmarksTitle, 'detect headings|detect bookmarks|recover outline|auto bookmark|generate bookmarks|bookmarks from structure|章标题书签|识别标题|识别书签|自动书签|从文档结构生成书签'],
  'printed-bookmarks': ['organize', printedBookmarksTitle, 'printed contents|printed table of contents|table of contents to bookmarks|bookmarks from printed page numbers|toc to outline|纸面目录转书签|纸面目录|印刷目录|目录页转书签'],
  'bookmark-transfer': ['organize', bookmarkTransferTitle, 'copy bookmarks to another PDF|import bookmarks|export bookmarks|save PDF outline as JSON|keep bookmarks in a revised PDF|PDF24 bookmarks|迁移书签|导入书签|导出书签|书签转JSON|新版PDF保留书签'],
  bookmarks: ['organize', ['编辑书签', 'Edit bookmarks'], 'add bookmark|rename bookmark|edit outline|添加书签|修改目录|编辑目录'],
  pages: ['organize', ['打开页面选项', 'Open page controls'], 'page options|current page controls|页面选项'],
  'extract-pages': ['organize', ['提取页面', 'Extract pages'],
    'save selected pages|separate pages|split into zip|one pdf per page|提取指定页|导出指定页|另存几页|单页打包', downloadSelectedPagesLabel],
  'split-pages': ['organize', ['拆分 PDF', 'Split PDF'],
    'split by chapters|split by bookmarks|split by page count|split by file size|split at page|maximum file size|cut points|divide document|pages per file|按书签拆分|按页数拆分|按大小拆分|文件大小上限|切点|分章|分卷|拆分页面', splitByBookmarksLabel],
  'spread-split': ['organize', ['拆开扫描跨页', 'Split two-page scans'], 'split pdf down the middle|split scanned spreads|split book scan|split a page in half|split left and right|manga pages|book gutter|book spine|find cut lines|双页扫描|扫描跨页|拆开跨页|跨页拆分|左右切开|上下切开|拆分书籍扫描|书脊|建议切线'],
  'page-size': ['organize', pageSizeTitle, 'resize page size|change paper size|standardize paper|normalize paper|fit to a4|letter size|uniform pages|add margins|调整纸张|统一尺寸|纸张尺寸|转换为 A4|添加页边距|页面大小'],
  'page-crop': ['organize', pageCropTitle, 'trim blank margins|remove white margins|auto crop|crop pdf|crop pages|crop margins|裁白边|切掉页面白边|剪掉白边|逐页裁切|裁剪白边|裁切页面|页面裁切'],
  select: ['edit', ['选择页面对象', 'Select objects'], 'selection|move annotation|选取对象|移动批注|objekte markieren|objekt markieren',
    null, [['选中文字', 'Select text']]],
  text: ['edit', ['添加文字', 'Add text'], 'text box|type on pdf|insert text|write on pdf|加文字|打字|插入文字|加文本框'],
  image: ['edit', ['插入图片', 'Insert image'], 'add photo|place image|add picture|加图片|放照片|添加图片'],
  'photo-correct': ['edit', ['拉正斜拍照片', 'Correct a document photo'], 'perspective correction|correct photographed document|four corners|camera document|透视校正|斜拍文档|斜拍照片|四角裁切'],
  'page-images': ['edit', ['编辑原图', 'Edit page images'], 'replace image|remove picture|edit embedded image|替换原图|编辑已有图片|删除原图'],
  table: ['edit', ['添加表格', 'Add table'], 'insert table|place a table|插入表格|放表格'],
  'page-tables': ['edit', ['编辑已放置的表格', 'Edit placed tables'], 'edit table cells|change table rows|resize table|表格单元格|修改表格|调整表格行列'],
  'existing-table': ['edit', existingTableTitle, 'edit existing table|correct pdf table|change a number in pdf table|edit imported table|change price in a table|编辑原有表格|修改原表|修改已有表格|改表格数字'],
  replace: ['edit', ['编辑文字', 'Edit text'], 'edit existing text|change wording|replace text|edit a paragraph|reflow paragraph|wrap text|改原文|替换文字|修改已有文字|编辑段落|整段替换|段落换行|改文字|改文本|修改文字|修改文本|改正文|编辑原文|替换原文|修改一段文字|编辑一段文字|編輯原文|修改內文',
    ['修改原文', 'Replace original text'], [
      ['编辑 PDF 文字', 'Edit PDF text'], ['替换文字', 'Replace text'],
      '改 PDF 文字|改PDF文字|修改 PDF 文字|修改PDF文字|text ändern|文字を変更|本文を編集|تعديل النص',
    ]],
  'batch-replace': ['edit', batchReplaceTitle, 'find and replace|replace all|replace a code|replace across PDF pages|batch text replacement|批量修改正文|跨页替换|查找替换|全部替换|批量改编号|查找并替换|查找和替换',
    null, ['查找原文并替换|查找文字并替换|查找文本并替换|搜索替换']],
  design: ['edit', ['制作表单', 'Design form'], 'create fillable pdf|add form fields|interactive form|edit dropdown options|edit form choices|list box options|copy form field|duplicate field across pages|linked form fields|arrange fields|align form fields|space fields evenly|match field sizes|form tab order|field tab order|keyboard field order|drag field sequence|text field settings|character limit|comb field|character boxes|field appearance|form field colors|field border|field calculations|calculate form totals|calculation order|set formula|field formats|date field|time field|date and time format|12-hour clock|24-hour clock|number format|currency format|percentage format|decimal places|set field separators|allowed number range|minimum maximum field|numeric limits|填写范围|数值上下限|字段格式|日期字段|时间字段|日期和时间格式|24小时制|12小时制|字段数字格式|货币格式|百分比格式|小数位数|字段计算|表单公式|计算顺序|字段外观|表单颜色|字段边框|文字字段设置|设置文字字段字符上限|字符上限|分格输入|填写顺序|表单 Tab 顺序|键盘填写顺序|复制表单字段|跨页复制字段|同步表单字段|排列字段|对齐表单字段|字段等距|统一字段尺寸|制作可填表单|添加表单字段|编辑下拉选项|表单选项|建表单'],
  'detect-fields': ['edit', ['检测可填位置', 'Detect form fields'], 'auto detect fields|scan static form|识别表单|检测表单|自动识别填写位置'],
  review: ['review', ['添加审阅和批注', 'Review and comment'], 'comments|review notes|annotate text|add a comment|添加批注|审阅|评论|标注文句'],
  'review-exchange': ['review', pdfReviewExchangeTitle, 'xfdf|import comments|export comments|merge reviews|review file|批注文件|导入批注|导出批注|合并审阅'],
  links: ['edit', pdfLinkEditTitle, 'link|add link|edit link|add a link|hyperlink|clickable area|link to a page|change link destination|链接|添加链接|编辑链接|超链接|页内跳转',
    null, [findWebAddressesTitle, printedWebAddressQueries, printedWebAddressQueries[1]]],
  attachments: ['organize', pdfAttachmentsTitle, 'embedded files|find embedded files|view attachments|extract attachments|attach a file|add attachment|download attachment|page attachment|附件|查看附件|添加附件|下载附件|内嵌文件'],
  'review-copy': ['export', ['制作审阅副本', 'Create review copy'], 'flatten review marks|export comments|printable review notes|导出评论|固定审阅标记|审阅副本'],
  preflight: ['export', ['PDF 交付检查', 'Check PDF delivery'], 'preflight|check accessibility|screen reader|check archiving|pdf/a|pdf/ua|validate PDF/A|verify PDF/A|embedded fonts|reading order|edit reading order|reorder PDF tags|table headers|table header scope|accessible PDF table|figure description|alt text|alternate text|field description|form tooltip|control description|widget label|无障碍检查|归档检查|检查 PDF/A|验证 PDF/A|字体嵌入|阅读顺序|编辑阅读顺序|表头关联|表格无障碍|行表头|列表头|插图说明|图表说明|替代文本|表单字段说明|表单控件说明|填写提示'],
  ink: ['review', ['用笔手写', 'Draw with pen'], 'handwrite|freehand|ink|画笔|手写|涂写'],
  'highlight-text': ['review', ['荧光标记', 'Highlight text'], 'highlighter|mark text|highlight words|surligner|hervorheben|resaltar|ハイライト|マーカー|荧光笔|高亮|高亮文字|文字高亮|标记原文|划亮|textmarker|text markieren',
    ['高亮', 'Highlight'], ['markieren']],
  underline: ['review', ['下划线', 'Underline'], 'underline text|underlining|unterstreichen|souligner|subrayar|添加下划线|给文字加下划线|加底线'],
  strikeout: ['review', ['删除线', 'Strike through'], 'strikethrough|strike through text|cross out text|tachado|durchstreichung|texte barré|划掉文字|给文字加删除线', ['删除线', 'Strikeout']],
  squiggly: ['review', ['波浪线', 'Squiggly underline'], 'squiggle|wavy underline|underline text with a squiggly line|波浪下划线|波浪底线'],
  'sticky-note': ['review', ['便签', 'Sticky note'], 'post it|add note|note on page|便利贴|加便签|添加便笺', ['添加便签', 'Add sticky note']],
  highlight: ['review', ['标亮区域', 'Highlight area'], 'highlight box|mark area|框选标亮|高亮区域|框选高亮|bereich markieren|fläche markieren'],
  'draw-line': ['review', ['直线', 'Line'], 'draw line|draw a line|straight line|insert line|画线|画直线|添加直线|插入直线|畫線|畫直線|直線を引く'],
  'draw-arrow': ['review', ['箭头', 'Arrow'], 'draw arrow|draw an arrow|insert arrow|add arrow|draw arrows|画箭头|加箭头|添加箭头|插入箭头|畫箭頭|加箭頭|矢印を描く'],
  shape: ['review', ['绘制图形', 'Draw shapes'], 'circle|rectangle|square|stamp|cloud|圆形|矩形|画形状|印章',
    null, [['折线', 'Polyline'], ['多边形', 'Polygon'], ['引线标注', 'Callout'], ['云线', 'Cloud outline'], ['图章', 'Stamps'], ['自定义图章', 'Custom stamp']]],
  'insert-date': ['review', ['插入日期', 'Insert date'],
    "add date|today|today's date|current date|signing date|date stamp|添加日期|今天|今日日期|当天日期|签名日期|签署日期|簽署日期|簽名日期",
    ['日期', 'Date']],
  signature: ['review', ['放置可见签名', 'Place a visible signature'], 'sign|add signature|draw a signature|type a name|签名|签字|手写签名|添加签名',
    null, [
      ['签名', 'Sign the PDF'], ['放置签名', 'Place signature'], ['手写签名', 'Handwritten signature'],
      ['文字签名', 'Typed signature'], ['签名图片', 'Signature image'], ['姓名缩写', 'Initials'],
      'firma|firmar|firmar pdf|firma visible|añadir firma|insertar firma|dibujar firma|unterschrift',
    ]],
  redaction: ['privacy', ['永久隐去内容', 'Redact content'], "remove sensitive text|black out|hide personal information|hide an address|cover someone's address|打码|脱敏|涂黑|隐去敏感信息|遮住姓名|遮住地址"],
  privacy: ['privacy', ['检查 PDF 隐私', 'Check PDF privacy'], 'metadata|hidden data|remove attachments|sanitize pdf|remove PDF metadata|隐私检查|删元数据|删除元数据|清除 PDF 隐私信息|清理隐藏信息|删除附件'],
  'remove-protection': ['privacy', removePasswordTitle, 'unlock|remove password|unprotect|decrypt|去密码|移除密码|去掉密码|解除密码|去除密码|取消密码|解密|解锁', ['移除保护', 'Remove protection'], ['unlock pdf|remove password|解锁 PDF']],
  protection: ['privacy', pdfPasswordTitle, 'encrypt|lock pdf|add password|protect pdf|password protected pdf|deliver a password protected pdf|加密|加密码|设置密码'],
  marks: ['privacy', cleanupTitle, 'remove watermark|remove named watermark|erase watermark|page stamp|crop|scan cleanup|裁剪|去水印|移除命名水印|单页盖章|清理扫描', ['水印与清理', 'Watermark and cleanup']],
  'recognize-page': ['organize', ['识别本页文字', 'Recognize text on this page'], 'page ocr|recognize page|识别这一页|识别当前页'],
  'copy-text': ['export', ['复制本页文字', 'Copy page text'], 'copy wording|clipboard text|复制本页|复制文字'],
  'export-text': ['export', ['导出全文', 'Export PDF text'], 'plain text|txt|pdf to txt|export words|导出文字|导出纯文本|保存全文|PDF 转 TXT'],
  'fixed-form': ['export', ['固定表单副本', 'Create fixed form copy'], 'flatten form|flatten PDF|freeze fields|lock form values|固定填写结果|扁平化表单|扁平化 PDF 表单|锁定表单字段'],
  compress: ['export', ['压缩 PDF', 'Compress PDF'], 'reduce file size|shrink pdf|make pdf smaller|file is too big|file is too large|make it small enough to email|compress multiple PDFs|batch compression|compress to a file size limit|compress to a target size|压缩文件|文件变小|文件太大|体积太大|缩小体积|压缩多份|批量压缩|压缩到|按大小压缩|压缩到指定大小'],
  booklet: ['export', bookletTitle, 'print booklet|booklet layout|booklet imposition|folded booklet|打印小册子|PDF 小册子|小册子拼版'],
  print: ['export', ['打印 PDF', 'Print PDF'], 'print|paper|print preview|save as pdf from printer|打印|纸张|打印预览|打出来'],
  'document-properties': ['export', ['编辑文档属性', 'Edit document properties'],
    'metadata|change document title|primary language|show document title|文档标题|主要语言|元数据|文档属性|标题显示'],
  'opening-view': ['export', ['设置 PDF 打开视图', 'Set PDF opening view'],
    'initial view|start page|open to page|viewer preferences|initial zoom|page layout|打开视图|起始页|打开位置|默认缩放|页面排列'],
  share: ['export', ['分享 PDF', 'Share PDF'], 'send pdf|share file|转发pdf|发送文件'],
  // Keep bare save/export requests separate from exporting comments, pages or images.
  download: ['export', ['下载 PDF', 'Download PDF'], 'save copy|save pdf|export pdf|下载副本|保存文件|另存pdf',
    ['下载这个 PDF', 'Download this PDF'], [
      '导出 PDF|导出PDF|保存 PDF|保存PDF|匯出 PDF|匯出PDF|儲存 PDF|儲存PDF|pdf speichern|enregistrer le pdf|guardar pdf|pdf を保存|pdfを保存|حفظ pdf',
    ]],
  'save-local-file': ['export', ['将 PDF 保存到文件', 'Save PDF to a file'], 'save as|choose destination|choose folder|选择保存位置|另存为'],
};

export const commonPdfTasks = {
  'organize-pages': ['移动、旋转、插入或删除页面', 'Move, rotate, insert or delete pages'],
  forms: ['填写已有的输入框和选项', 'Complete existing fields and choices'],
  text: ['在页面上放置可移动的文字框', 'Place a movable text box on the page'],
  signature: ['手写签名，或添加姓名、签名图片', 'Draw, type or insert a signature image'],
  compress: ['减小文件大小，方便发送', 'Make the file smaller for sending'],
  'word-export': ['把内容转成可编辑的文档', 'Create an editable Word document'],
  'table-extract': ['把页面中的表格导出成工作簿', 'Save tables in an Excel workbook'],
};
const commonTaskOrder = Object.keys(commonPdfTasks);
const thumbnailSelectionDetails = ['点缩略图选页。批量操作时开启多选。', 'Select thumbnails. Use multi-select for several pages.'];

// The replacement details describe the visible choices without contributing to search.
export const pdfToolDetails = {
  ...commonPdfTasks,
  'delete-pages': thumbnailSelectionDetails,
  'copy-pages': ['复制到原第几页前', 'Copy before original page'],
  'rotate-pages': thumbnailSelectionDetails,
  'insert-pages': ['添加来源 PDF', 'Add source PDFs'],
  'add-blank-page': thumbnailSelectionDetails,
  'embedded-images': ['保存 PDF 页面中一张受支持的图片', 'Save one supported image from a PDF page'],
  replace: ['预览对所选原文的修改', 'Preview a change to selected original text'],
  'batch-replace': ['选择并预览跨页替换的匹配项', 'Choose and preview matches across pages'],
};

const stopWords = new Set('a an the to into this that there my me i want need can could please how do pdf file document some it'.split(' '));
const exactOnlyTools = new Set(['delete-pages', 'copy-pages', 'rotate-pages', 'insert-pages', 'add-blank-page']);
export function pdfToolLabel(id, t) {
  return t(...catalog[id][1]);
}

export function pdfToolActions(actions) {
  return actions.map(({ id, disabled }) => ({ id: 'pdf.tool.' + id, format: 'pdf', kind: 'workbench-tool',
    label: catalog[id][1][1], labelZh: catalog[id][1][0], category: catalog[id][0],
    state: disabled ? 'unavailable' : 'workbench-only', ...(disabled && { reason: disabled[1] }) }));
}

export function findPdfTools(actions, input, group, t, exactActionTerms = {}) {
  const query = prepareToolQuery(input, stopWords);
  // Reuse public routes, including directional conversions. A few workflows
  // use different command IDs or a shared export dialog in the workspace.
  const task = searchTask(query, input);
  const intent = pdfWorkspaceIntent(query) ?? (task === 'jpg-to-pdf' ? 'photo-pdf' : task === 'pdf-to-jpg' ? 'image-export' :
    task === 'merge-pdf' ? 'merge-pdf' : task === 'unlock-pdf' ? 'remove-protection' :
    task === 'pdf-editor' && !actions.some(({ id }) => id === 'edit') ? 'replace' : toolPages[task]?.action);
  const matchesExact = (term) => prepareToolQuery(term, stopWords).text === query.text;
  const exactJpeg = task === 'pdf-to-jpg' || exactActionTerms['image-export-jpg']?.some(matchesExact);
  const exactPhotoPdf = (intent === 'photo-pdf' || matchesExact('JPG to PDF') || exactActionTerms['photo-pdf']?.some(matchesExact)) &&
    actions.some((action) => action.id === 'photo-pdf' && !action.disabled);
  const wantsJpeg = !query.tokens.includes('png') && (exactJpeg || query.tokens.includes('jpg') || query.tokens.includes('jpeg'));
  const matches = [];
  for (const action of actions) {
    const [category, label, synonyms, actionAlias, exactAliases] = catalog[action.id];
    if (group && category !== group) continue;
    const exactOnly = exactOnlyTools.has(action.id);
    if (exactOnly && action.id !== intent) {
      const terms = action.id === 'add-blank-page' ? [...label, t?.(...label), ...synonyms.split('|')] : exactActionTerms[action.id];
      if (!query.text || !terms?.some((term) => term && matchesExact(term))) continue;
    }
    if (exactPhotoPdf && ['image-export', 'image'].includes(action.id)) continue;
    if (intent === 'image-export' && action.id === 'photo-pdf') continue;
    if (intent === 'protection' && action.id === 'remove-protection' ||
        intent === 'remove-protection' && action.id === 'protection') continue;
    if (!query.text) {
      const priority = commonTaskOrder.indexOf(action.id);
      if (!action.disabled || group) matches.push({ action, score: priority < 0 ? commonTaskOrder.length : priority });
      continue;
    }
    const names = [...label, ...(action.label ?? [])];
    const localName = t?.(...(action.label ?? label));
    if (localName && !names.includes(localName)) names.push(localName);
    const detail = commonPdfTasks[action.id];
    const localDetail = detail && t?.(...detail);
    let aliases = localDetail && !detail.includes(localDetail) ? synonyms + '|' + localDetail : synonyms;
    if (actionAlias) aliases += '|' + [...actionAlias, t?.(...actionAlias)].filter(Boolean).join('|');
    const exact = exactOnly || (action.id === 'image-export' && exactJpeg) || (action.id === 'photo-pdf' && exactPhotoPdf) ||
      exactActionTerms[action.id]?.some(matchesExact) || exactAliases?.some((alias) => {
        const value = typeof alias === 'string' ? alias : t?.(...alias) ?? alias[1];
        return value.split('|').some(matchesExact);
      });
    const score = intent === action.id ? -2 : exact ? -1 : scoreToolNames(query, names, aliases);
    if (score !== undefined) matches.push({ action, score });
  }
  return matches.sort((first, second) => first.score - second.score || Number(Boolean(first.action.disabled)) - Number(Boolean(second.action.disabled)))
    .map(({ action }) => ({ ...action, group: catalog[action.id][0],
      ...(wantsJpeg && action.id === 'image-export' && { initialFormat: 'jpg' }) }));
}

export const pdfToolsThatRewrite = new Set(['fixed-form', 'review-copy', 'searchable', 'straighten', 'protection', 'remove-protection', 'merge-pdf', 'compress', 'document-properties', 'opening-view', 'replace-pages', 'page-labels', 'contents-pages', 'running-labels', 'batch-numbering', 'batch-fill', 'spread-split', 'page-size', 'page-crop', 'booklet', 'blank-pages', 'duplicate-pages', 'watermark', 'page-tables', 'existing-table', 'batch-replace']);

export function editorToolPermissions(info, signedEdit) {
  const canExtractPages = info.assembleAllowed && info.extractAllowed;
  const allowed = {
    select: info.annotateAllowed, text: info.annotateAllowed, image: info.annotateAllowed, 'photo-correct': info.annotateAllowed,
    table: info.annotateAllowed || info.editAllowed && !info.encrypted,
    'page-images': info.editAllowed && !info.encrypted, 'page-tables': info.editAllowed && !info.encrypted,
    'existing-table': info.editAllowed && info.extractAllowed && !info.encrypted,
    'batch-replace': info.editAllowed && info.extractAllowed && !info.encrypted,
    replace: info.editAllowed && !info.encrypted, review: info.annotateAllowed, redaction: info.editAllowed && !info.encrypted,
    'review-exchange': info.annotateAllowed || info.extractAllowed,
    links: info.annotateAllowed,
    attachments: info.extractAllowed || info.editAllowed || info.annotateAllowed,
    'attachment-add': info.editAllowed || info.annotateAllowed,
    'find-text': true, compare: true, privacy: true, preflight: true,
    'document-properties': info.editAllowed && !info.encrypted, 'opening-view': info.editAllowed && !info.encrypted,
    ...reviewPermissions(info.annotateAllowed), ink: info.annotateAllowed, highlight: info.annotateAllowed, shape: info.annotateAllowed,
    'draw-line': info.annotateAllowed, 'draw-arrow': info.annotateAllowed,
    'insert-date': info.annotateAllowed, signature: info.annotateAllowed, 'certificate-sign': info.fillAllowed || info.editAllowed, forms: info.fillAllowed, design: info.editAllowed && info.fillAllowed,
    'form-data': info.fillAllowed || info.extractAllowed, 'form-reset': info.fillAllowed,
    'form-responses': info.extractAllowed,
    'batch-fill': info.fillAllowed,
    compress: true, protection: true, 'remove-protection': info.encrypted,
    'merge-pdf': canExtractPages && !info.encrypted,
    pages: info.assembleAllowed, 'organize-pages': info.assembleAllowed,
    'delete-pages': info.assembleAllowed, 'copy-pages': info.assembleAllowed, 'rotate-pages': info.assembleAllowed,
    'insert-pages': info.assembleAllowed, 'add-blank-page': info.assembleAllowed,
    'extract-pages': canExtractPages, 'split-pages': canExtractPages,
    'blank-pages': canExtractPages && !info.encrypted,
    'duplicate-pages': canExtractPages && !info.encrypted,
    'spread-split': canExtractPages && info.editAllowed && !info.encrypted,
    'page-size': info.assembleAllowed && info.editAllowed && !info.encrypted,
    'page-crop': canExtractPages && info.editAllowed && !info.encrypted,
    booklet: canExtractPages && info.highQualityPrint && !info.encrypted,
    'replace-pages': info.assembleAllowed && info.editAllowed && !info.encrypted,
    'page-labels': info.editAllowed && !info.encrypted,
    'contents-pages': info.assembleAllowed && info.annotateAllowed && !info.encrypted,
    'heading-bookmarks': canExtractPages && !info.encrypted,
    'printed-bookmarks': canExtractPages && !info.encrypted,
    'bookmark-transfer': canExtractPages && !info.encrypted,
    'running-labels': info.editAllowed && !info.encrypted,
    watermark: info.editAllowed && !info.encrypted,
    'batch-numbering': info.editAllowed && !info.encrypted,
    bookmarks: info.assembleAllowed, 'detect-fields': info.editAllowed && info.fillAllowed,
    searchable: info.extractAllowed && !info.encrypted, straighten: info.editAllowed && info.extractAllowed && !info.encrypted,
    'table-extract': info.extractAllowed, 'word-export': info.extractAllowed, 'image-export': info.extractAllowed,
    marks: info.editAllowed && !info.encrypted,
  };
  if (!signedEdit) return allowed;
  return {
    ...Object.fromEntries(Object.keys(allowed).map((id) => [id, false])),
    'find-text': allowed['find-text'], compare: allowed.compare, privacy: allowed.privacy, preflight: allowed.preflight,
    'table-extract': allowed['table-extract'], 'word-export': allowed['word-export'], 'image-export': allowed['image-export'],
    forms: allowed.forms && signedEdit.editableFields.length > 0,
    'form-data': info.extractAllowed || allowed.forms && signedEdit.editableFields.length > 0,
    'form-reset': allowed.forms && signedEdit.editableFields.length > 0,
    'form-responses': allowed['form-responses'],
    'certificate-sign': allowed['certificate-sign'] && Boolean(signedEdit.sign),
    ...reviewPermissions(allowed.review && signedEdit.review), review: allowed.review && signedEdit.review, ink: allowed.ink && signedEdit.review,
    'review-exchange': info.extractAllowed || allowed.review && signedEdit.review,
    attachments: info.extractAllowed,
    highlight: allowed.highlight && signedEdit.review, shape: allowed.shape && signedEdit.review,
    'draw-line': allowed['draw-line'] && signedEdit.review, 'draw-arrow': allowed['draw-arrow'] && signedEdit.review,
  };
}

export function encryptedPdfToolRequirements(info, permissions) {
  if (!info.encrypted) return new Set();
  const plain = editorToolPermissions({ ...info, encrypted: false });
  return new Set(Object.keys(plain).filter((id) => plain[id] && !permissions[id]));
}

export const readerEditorTools = [
  'delete-pages', 'copy-pages', 'rotate-pages', 'insert-pages', 'add-blank-page', 'organize-pages', 'blank-pages', 'duplicate-pages', 'replace-pages', 'page-labels', 'running-labels', 'extract-pages', 'split-pages', 'text', 'replace', 'image', 'photo-correct', 'page-images', 'table', 'review', 'signature', 'insert-date', 'redaction',
  ...Object.keys(pdfReviewTools), 'ink', 'highlight', 'shape', 'draw-line', 'draw-arrow', 'design', 'detect-fields', 'watermark', 'marks', 'form-data', 'form-reset', 'review-exchange', 'links', 'page-tables', 'existing-table', 'batch-replace',
];
