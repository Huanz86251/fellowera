import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import de from '../src/app/locales/de.json' with { type: 'json' };
import esEs from '../src/app/locales/es-es.json' with { type: 'json' };
import fr from '../src/app/locales/fr.json' with { type: 'json' };
import ja from '../src/app/locales/ja.json' with { type: 'json' };
import ptBr from '../src/app/locales/pt-br.json' with { type: 'json' };
import { latexPackageReportFilename, latexPackageReportLocales, webLocale } from '../src/app/web-locales.js';

const engines = ['pdflatex', 'xelatex', 'lualatex'];
const engineLabel = { pdflatex: 'pdfLaTeX', xelatex: 'XeLaTeX', lualatex: 'LuaLaTeX' };
const kinds = ['package', 'class', 'regression'];
const caseId = ({ engine, kind, name }) => [engine, kind, name].join(' ');
const entity = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value) => String(value).replace(/[&<>"']/g, (character) => entity[character]);

function* matrixSpecs(suites) {
  for (const suite of suites) {
    yield* suite.specs ?? [];
    yield* matrixSpecs(suite.suites ?? []);
  }
}

function verifiedOutcome(test, sample) {
  if (test.results.length !== 1) return 'pending';
  const [run] = test.results;
  const attachments = run.attachments.filter(({ name, contentType }) => name === 'package-compatibility' && contentType === 'application/json');
  if (attachments.length !== 1 || typeof attachments[0].body !== 'string') return 'pending';
  const receipt = JSON.parse(Buffer.from(attachments[0].body, 'base64').toString('utf8'));
  if (caseId(receipt) !== caseId(sample) || receipt.expected !== sample.result) return 'pending';
  if (test.status !== 'expected' || test.expectedStatus !== 'passed' || run.status !== 'passed') {
    return receipt.status === 'Compile failed' ? 'failed' : 'pending';
  }
  if (sample.result === 'pdf' && receipt.outcome === 'rendered-pdf' &&
      Number.isSafeInteger(receipt.pdf?.pages) && receipt.pdf.pages > 0 &&
      Number.isSafeInteger(receipt.pdf?.bytes) && receipt.pdf.bytes > 5) return 'pdf';
  if (sample.result === 'requires-shell-escape' && receipt.outcome === 'expected-shell-restriction') return 'shell';
  return 'pending';
}

export function summarizePackageCompatibility(report, cases, revision) {
  if (!/^[0-9a-f]{40}$/u.test(revision)) throw new Error('Use the full candidate commit ID.');
  const tested = new Date(report.stats.startTime);
  if (!Number.isFinite(tested.getTime())) throw new Error('The report must include its start time.');
  const specs = new Map();
  for (const spec of matrixSpecs(report.suites)) {
    if (specs.has(spec.title) || spec.tests.length !== 1) throw new Error('Expected one browser result per case.');
    specs.set(spec.title, spec.tests[0]);
  }
  const caseIdentifiers = new Set(cases.map(caseId));
  if (cases.length !== caseIdentifiers.size || specs.size !== cases.length) throw new Error('Use the complete compatibility matrix.');
  const rows = cases.map((sample) => {
    const { name, engine, kind } = sample;
    const result = specs.get(caseId(sample));
    if (!result || !engines.includes(engine) || !kinds.includes(kind) || !/^[A-Za-z0-9][A-Za-z0-9.+-]{0,79}$/u.test(name)) {
      throw new Error('Unexpected compatibility case.');
    }
    if (!result.results.length || result.status === 'skipped' || result.results.every(({ status }) => status === 'interrupted' || status === 'skipped')) {
      throw new Error('Finish the browser matrix before generating the report.');
    }
    return { name, engine, kind, outcome: verifiedOutcome(result, sample), ...(sample.projectCjkFont && { projectCjkFont: true }) };
  });
  return { revision, tested, rows };
}

function workbenchLabels({ messages }) {
  return { title: messages['Supported LaTeX packages'], product: messages['LaTeX workbench'] };
}

const copy = {
  en: {
    title: 'Supported LaTeX packages', product: 'LaTeX workbench',
    summary: 'Look up a .sty or .cls file and compare sample results for pdfLaTeX, XeLaTeX and LuaLaTeX. Check what to do if a file is missing.',
    intro: 'These results use sample documents compiled in Chromium. A successful check downloaded a PDF and verified its text. They cover the engine and package combinations shown below. Other uses of the same package may need additional files.',
    catalog: {
      missing: 'Missing a package or class?',
      instructions: 'Copy the .sty or .cls name from the compiler error and check the sample for your engine. If the file came with your template, add it and its dependencies to the project in their original folders, then recompile.',
      find: 'Use your browser’s Find command to search the tables.',
      search: 'Package or class name', engine: 'Engine', allEngines: 'All engines', allResults: 'All results', clear: 'Clear filters',
      count: 'Showing {count} of {total} samples', empty: 'No matching samples. Try another name or clear the filters.',
    },
    revision: 'Tested build', tested: 'Test date (Pacific Time)', type: 'Type', name: 'Package or class', result: 'Result',
    kinds: { class: 'Document class', package: 'Package', regression: 'Regression check' },
    outcomes: { pdf: 'PDF verified', shell: 'Requires an external program', failed: 'Sample did not compile', pending: 'Not yet verified' },
    projectCjkFont: 'The sample includes a Noto CJK project font and uses fontset=none.',
    xeCjkProjectFont: 'The sample selects a Noto CJK font by its project file name.',
    alternative: 'Use listings for code highlighting without an external program.',
    alternatives: {
      ctex: String.raw`This sample selects fontset=fandol. To use a project font, set fontset=none and choose it with \setCJKmainfont.`,
      xeCJK: 'This sample selects FandolSong-Regular.otf. You can add a CJK .otf to the project and select it by filename.',
      'unicode-math': String.raw`Use \setmathfont{latinmodern-math.otf} to select the tested font file.`,
    },
  },
  zh: {
    title: '支持的 LaTeX 宏包', product: 'LaTeX 工作台',
    summary: '输入 .sty 或 .cls 文件名，查看 pdfLaTeX、XeLaTeX 和 LuaLaTeX 的样例编译结果，了解缺少文件时如何处理。',
    intro: '这些结果来自在 Chromium 中编译的样例。通过的样例已下载 PDF 并核对正文。每项结果对应下方列出的引擎和宏包组合。同一宏包的其他用法可能需要额外文件。',
    catalog: {
      missing: '缺少宏包或文档类？',
      instructions: '复制编译错误中的 .sty 或 .cls 文件名，查看对应引擎的样例。如果文件随模板提供，请将它和依赖文件按原目录结构加入项目，再重新编译。',
      find: '可用浏览器的页面查找功能搜索下方表格。',
      search: '宏包或文档类名称', engine: '编译引擎', allEngines: '所有引擎', allResults: '所有结果', clear: '清除筛选',
      count: '显示 {count} 个样例，共 {total} 个', empty: '没有匹配的样例。请试试其他名称，或清除筛选。',
    },
    revision: '测试版本', tested: '测试日期（太平洋时间）', type: '类别', name: '宏包或文档类', result: '结果',
    kinds: { class: '文档类', package: '宏包', regression: '回归检查' },
    outcomes: { pdf: 'PDF 已核验', shell: '需要外部程序', failed: '样例未能编译', pending: '尚未核验' },
    projectCjkFont: '此样例随稿附带 Noto CJK 字体，并设为 fontset=none。',
    xeCjkProjectFont: '此样例按项目内的文件名选用 Noto CJK 字体。',
    alternative: '可改用 listings 高亮代码，无需运行外部程序。',
    alternatives: {
      ctex: String.raw`此样例使用 fontset=fandol。要使用项目内的字体，可设为 fontset=none，再用 \setCJKmainfont 选择。`,
      xeCJK: '此样例使用 FandolSong-Regular.otf。可以把支持中日韩文字的 .otf 加入项目，再按文件名选择。',
      'unicode-math': String.raw`可用 \setmathfont{latinmodern-math.otf} 选择已核验的字体文件。`,
    },
  },
  'zh-hant': {
    title: '支援的 LaTeX 巨集套件', product: 'LaTeX 工作台',
    summary: '輸入 .sty 或 .cls 檔名，查看 pdfLaTeX、XeLaTeX 與 LuaLaTeX 的範例編譯結果，瞭解如何處理缺少的檔案。',
    intro: '這些結果來自在 Chromium 中編譯的範例。通過的範例已下載 PDF 並核對正文。每項結果對應下方列出的編譯引擎和巨集套件組合。同一套件的其他用法可能需要額外檔案。',
    catalog: {
      missing: '缺少巨集套件或文件類別？',
      instructions: '複製編譯錯誤中的 .sty 或 .cls 檔名，查看對應引擎的範例。如果檔案由範本提供，請將它和相依檔案依原本的資料夾結構加入專案，再重新編譯。',
      find: '可用瀏覽器的頁面尋找功能搜尋下方表格。',
      search: '巨集套件或文件類別名稱', engine: '編譯引擎', allEngines: '所有引擎', allResults: '所有結果', clear: '清除篩選',
      count: '顯示 {count} 個範例，共 {total} 個', empty: '找不到符合的範例。請試試其他名稱，或清除篩選。',
    },
    revision: '測試版本', tested: '測試日期（太平洋時間）', type: '類別', name: '巨集套件或文件類別', result: '結果',
    kinds: { class: '文件類別', package: '巨集套件', regression: '迴歸檢查' },
    outcomes: { pdf: 'PDF 已核對', shell: '需要外部程式', failed: '範例未能編譯', pending: '尚未核驗' },
    projectCjkFont: '此範例隨稿附帶 Noto CJK 字型，並設為 fontset=none。',
    xeCjkProjectFont: '此範例依專案內的檔名選用 Noto CJK 字型。',
    alternative: '可改用 listings 標示程式碼，無需執行外部程式。',
    alternatives: {
      ctex: String.raw`此範例使用 fontset=fandol。若要使用專案內的字型，可設為 fontset=none，再用 \setCJKmainfont 選取。`,
      xeCJK: '此範例使用 FandolSong-Regular.otf。可以將支援中日韓文字的 .otf 加入專案，再依檔名選取。',
      'unicode-math': String.raw`可用 \setmathfont{latinmodern-math.otf} 選取已核對的字型檔。`,
    },
  },
  de: {
    ...workbenchLabels(de),
    summary: 'Suchen Sie nach einer .sty- oder .cls-Datei. Vergleichen Sie Testläufe mit pdfLaTeX, XeLaTeX und LuaLaTeX und erfahren Sie, was bei fehlenden Dateien hilft.',
    intro: 'Die Ergebnisse beruhen auf Beispieldokumenten, die in Chromium kompiliert wurden. Bei einer erfolgreichen Prüfung wurde das PDF heruntergeladen und sein Text überprüft. Die Ergebnisse gelten für die unten aufgeführten Kombinationen aus LaTeX-Engine und Paket. Andere Verwendungen desselben Pakets können zusätzliche Dateien erfordern.',
    catalog: {
      missing: 'Fehlt ein Paket oder eine Dokumentklasse?',
      instructions: 'Kopieren Sie den .sty- oder .cls-Dateinamen aus der Fehlermeldung und prüfen Sie das Beispiel für Ihre LaTeX-Engine. Stammt die Datei aus Ihrer Vorlage, fügen Sie sie samt benötigten Dateien in der ursprünglichen Ordnerstruktur hinzu und kompilieren Sie erneut.',
      find: 'Durchsuchen Sie die Tabellen mit der Suchfunktion Ihres Browsers.',
      search: 'Paket- oder Klassenname', engine: 'LaTeX-Engine', allEngines: 'Alle Engines', allResults: 'Alle Ergebnisse', clear: 'Filter zurücksetzen',
      count: '{count} von {total} Beispielen', empty: 'Keine passenden Beispiele. Geben Sie einen anderen Namen ein oder setzen Sie die Filter zurück.',
    },
    revision: 'Getestete Version', tested: 'Testdatum (US-Pazifikzeit)', type: 'Typ', name: 'Paket oder Dokumentklasse', result: 'Ergebnis',
    kinds: { class: 'Dokumentklasse', package: 'Paket', regression: 'Regressionstest' },
    outcomes: { pdf: 'PDF überprüft', shell: 'Externes Programm erforderlich', failed: 'Beispiel ließ sich nicht kompilieren', pending: 'Noch nicht überprüft' },
    projectCjkFont: 'Zum Beispielprojekt gehört eine Noto-CJK-Schriftdatei. Das Beispiel verwendet fontset=none.',
    xeCjkProjectFont: 'Das Beispiel wählt eine Noto-CJK-Schrift anhand ihres Dateinamens im Projekt aus.',
    alternative: 'Mit listings können Sie Code ohne externes Programm hervorheben.',
    alternatives: {
      ctex: 'Dieses Beispiel verwendet fontset=fandol. Für eine Schrift aus dem Projekt setzen Sie fontset=none und wählen die Schrift mit \\setCJKmainfont aus.',
      xeCJK: 'Dieses Beispiel verwendet FandolSong-Regular.otf. Sie können dem Projekt eine CJK-Schrift im .otf-Format hinzufügen und sie anhand des Dateinamens auswählen.',
      'unicode-math': 'Verwenden Sie \\setmathfont{latinmodern-math.otf}, um die getestete Schriftdatei auszuwählen.',
    },
  },
  fr: {
    ...workbenchLabels(fr),
    summary: 'Cherchez un fichier .sty ou .cls, comparez les essais avec pdfLaTeX, XeLaTeX et LuaLaTeX et découvrez comment ajouter un fichier manquant.',
    intro: 'Ces résultats proviennent de documents d’exemple compilés dans Chromium. Pour chaque essai réussi, le PDF a été téléchargé et son texte vérifié. Les résultats concernent les combinaisons de moteurs de compilation et de paquets indiquées ci-dessous. D’autres usages d’un même paquet peuvent nécessiter des fichiers supplémentaires.',
    catalog: {
      missing: 'Un paquet ou une classe manque ?',
      instructions: 'Copiez le nom du fichier .sty ou .cls indiqué dans l’erreur et consultez l’exemple pour votre moteur. Si le fichier est fourni avec votre modèle, ajoutez-le avec ses dépendances dans les dossiers d’origine, puis recompilez.',
      find: 'Utilisez la fonction de recherche du navigateur pour parcourir les tableaux.',
      search: 'Nom du paquet ou de la classe', engine: 'Moteur', allEngines: 'Tous les moteurs', allResults: 'Tous les résultats', clear: 'Effacer les filtres',
      count: 'Exemples affichés · {count} sur {total}', empty: 'Aucun exemple correspondant. Essayez un autre nom ou effacez les filtres.',
    },
    revision: 'Version testée', tested: 'Date du test (heure du Pacifique)', type: 'Type', name: 'Paquet ou classe de document', result: 'Résultat',
    kinds: { class: 'Classe de document', package: 'Paquet', regression: 'Test de non-régression' },
    outcomes: { pdf: 'PDF vérifié', shell: 'Nécessite un programme externe', failed: 'La compilation de l’exemple a échoué', pending: 'Pas encore vérifié' },
    projectCjkFont: 'L’exemple inclut une police Noto CJK dans le projet et utilise fontset=none.',
    xeCjkProjectFont: 'L’exemple sélectionne une police Noto CJK à l’aide du nom du fichier dans le projet.',
    alternative: 'Utilisez listings pour la coloration syntaxique du code sans programme externe.',
    alternatives: {
      ctex: 'Cet exemple utilise fontset=fandol. Pour utiliser une police du projet, définissez fontset=none, puis sélectionnez la police avec \\setCJKmainfont.',
      xeCJK: 'Cet exemple utilise FandolSong-Regular.otf. Vous pouvez ajouter une police CJK au format .otf au projet et la sélectionner par son nom de fichier.',
      'unicode-math': 'Utilisez \\setmathfont{latinmodern-math.otf} pour sélectionner le fichier de police testé.',
    },
  },
  ja: {
    ...workbenchLabels(ja),
    summary: '.sty または .cls ファイルを検索して、pdfLaTeX・XeLaTeX・LuaLaTeX でのサンプルのコンパイル結果と、ファイルが見つからない場合の対処法を確認できます。',
    intro: 'Chromium でサンプル文書をコンパイルした結果です。成功したテストでは PDF をダウンロードし、本文を確認しました。結果は以下に示すコンパイルエンジンとパッケージの組み合わせに対応しています。同じパッケージでも、使い方によっては追加のファイルが必要です。',
    catalog: {
      missing: 'パッケージや文書クラスが見つからない場合',
      instructions: 'コンパイルエラーに表示された .sty または .cls のファイル名をコピーし、使用中のエンジンのサンプルを確認してください。テンプレートに付属するファイルは、依存ファイルと一緒に元のフォルダー構成のままプロジェクトに追加し、再コンパイルしてください。',
      find: 'ブラウザーのページ内検索で表を検索できます。',
      search: 'パッケージ名または文書クラス名', engine: 'エンジン', allEngines: 'すべてのエンジン', allResults: 'すべての結果', clear: '絞り込みを解除',
      count: '{total} 件のサンプルのうち {count} 件を表示', empty: '一致するサンプルがありません。別の名前で検索するか、絞り込みを解除してください。',
    },
    revision: 'テストしたビルド', tested: 'テスト日（米国太平洋時間）', type: '種類', name: 'パッケージまたは文書クラス', result: '結果',
    kinds: { class: '文書クラス', package: 'パッケージ', regression: '回帰テスト' },
    outcomes: { pdf: 'PDF を確認済み', shell: '外部プログラムが必要', failed: 'サンプルをコンパイルできませんでした', pending: '未確認' },
    projectCjkFont: 'このサンプルでは、プロジェクトに Noto CJK フォントを含め、fontset=none を指定しています。',
    xeCjkProjectFont: 'このサンプルでは、プロジェクト内のファイル名で Noto CJK フォントを指定しています。',
    alternative: '外部プログラムを使わずにコードを強調表示するには、listings を使用してください。',
    alternatives: {
      ctex: 'このサンプルでは fontset=fandol を指定しています。プロジェクト内のフォントを使うには、fontset=none を指定し、\\setCJKmainfont でフォントを選択してください。',
      xeCJK: 'このサンプルでは FandolSong-Regular.otf を指定しています。CJK フォントの .otf ファイルをプロジェクトに追加し、ファイル名で指定することもできます。',
      'unicode-math': 'テスト済みのフォントファイルを選択するには、\\setmathfont{latinmodern-math.otf} を使用してください。',
    },
  },
  'es-es': {
    ...workbenchLabels(esEs),
    summary: 'Busca un archivo .sty o .cls, compara las pruebas con pdfLaTeX, XeLaTeX y LuaLaTeX y consulta qué hacer si falta el archivo.',
    intro: 'Los resultados proceden de documentos de ejemplo compilados en Chromium. En cada prueba satisfactoria se descargó el PDF y se comprobó su texto. Los resultados se refieren a las combinaciones de motor de compilación y paquete que se muestran a continuación. Otros usos de un mismo paquete pueden requerir archivos adicionales.',
    catalog: {
      missing: '¿Falta un paquete o una clase?',
      instructions: 'Copia el nombre del archivo .sty o .cls del error de compilación y consulta el ejemplo para tu motor. Si el archivo venía con la plantilla, añádelo al proyecto con sus dependencias en las carpetas originales y vuelve a compilar.',
      find: 'Usa la función de búsqueda del navegador para buscar en las tablas.',
      search: 'Nombre del paquete o de la clase', engine: 'Motor', allEngines: 'Todos los motores', allResults: 'Todos los resultados', clear: 'Borrar filtros',
      count: '{count} de {total} ejemplos', empty: 'No hay ejemplos que coincidan. Prueba con otro nombre o borra los filtros.',
    },
    revision: 'Versión probada', tested: 'Fecha de la prueba (hora del Pacífico)', type: 'Tipo', name: 'Paquete o clase de documento', result: 'Resultado',
    kinds: { class: 'Clase de documento', package: 'Paquete', regression: 'Prueba de regresión' },
    outcomes: { pdf: 'PDF verificado', shell: 'Requiere un programa externo', failed: 'El ejemplo no se compiló', pending: 'Pendiente de verificar' },
    projectCjkFont: 'El ejemplo incluye una fuente Noto CJK en el proyecto y utiliza fontset=none.',
    xeCjkProjectFont: 'El ejemplo selecciona una fuente Noto CJK por el nombre de su archivo en el proyecto.',
    alternative: 'Usa listings para resaltar código sin un programa externo.',
    alternatives: {
      ctex: 'Este ejemplo usa fontset=fandol. Para utilizar una fuente del proyecto, establece fontset=none y selecciónala con \\setCJKmainfont.',
      xeCJK: 'Este ejemplo usa FandolSong-Regular.otf. Puedes añadir al proyecto una fuente CJK en formato .otf y seleccionarla por el nombre del archivo.',
      'unicode-math': 'Usa \\setmathfont{latinmodern-math.otf} para seleccionar el archivo de fuente probado.',
    },
  },
  'pt-br': {
    ...workbenchLabels(ptBr),
    summary: 'Busque um arquivo .sty ou .cls, compare os testes com pdfLaTeX, XeLaTeX e LuaLaTeX e veja o que fazer se o arquivo estiver faltando.',
    intro: 'Os resultados vêm de documentos de exemplo compilados no Chromium. Em cada teste bem-sucedido, o PDF foi baixado e seu texto foi conferido. Os resultados se referem às combinações de mecanismo de compilação e pacote mostradas abaixo. Outros usos do mesmo pacote podem exigir arquivos adicionais.',
    catalog: {
      missing: 'Está faltando um pacote ou uma classe?',
      instructions: 'Copie o nome do arquivo .sty ou .cls da mensagem de erro e consulte o exemplo para seu compilador. Se o arquivo veio com o modelo, adicione-o ao projeto com as dependências nas pastas originais e compile novamente.',
      find: 'Use a busca do navegador para pesquisar nas tabelas.',
      search: 'Nome do pacote ou da classe', engine: 'Compilador', allEngines: 'Todos os compiladores', allResults: 'Todos os resultados', clear: 'Limpar filtros',
      count: 'Exibindo {count} de {total} exemplos', empty: 'Nenhum exemplo encontrado. Tente outro nome ou limpe os filtros.',
    },
    revision: 'Versão testada', tested: 'Data do teste (horário do Pacífico)', type: 'Tipo', name: 'Pacote ou classe de documento', result: 'Resultado',
    kinds: { class: 'Classe de documento', package: 'Pacote', regression: 'Teste de regressão' },
    outcomes: { pdf: 'PDF verificado', shell: 'Requer um programa externo', failed: 'O exemplo não compilou', pending: 'Ainda não verificado' },
    projectCjkFont: 'O exemplo inclui uma fonte Noto CJK no projeto e usa fontset=none.',
    xeCjkProjectFont: 'O exemplo seleciona uma fonte Noto CJK pelo nome do arquivo no projeto.',
    alternative: 'Use listings para destacar código sem precisar de um programa externo.',
    alternatives: {
      ctex: 'Este exemplo usa fontset=fandol. Para usar uma fonte do projeto, defina fontset=none e selecione a fonte com \\setCJKmainfont.',
      xeCJK: 'Este exemplo usa FandolSong-Regular.otf. Você pode adicionar ao projeto uma fonte CJK em formato .otf e selecioná-la pelo nome do arquivo.',
      'unicode-math': 'Use \\setmathfont{latinmodern-math.otf} para selecionar o arquivo de fonte testado.',
    },
  },
};
const publicUrl = (locale) => new URL(latexPackageReportFilename(locale), 'https://fellowera.com/').href;

export function renderPackageCompatibility({ revision, tested, rows }, locale) {
  const text = copy[locale];
  const { catalog } = text;
  const { tag } = webLocale(locale);
  const alternates = latexPackageReportLocales.filter(({ id }) => id !== locale).map(({ id, tag: language, name }) =>
    '<a href="./' + latexPackageReportFilename(id) + '" lang="' + language + '" hreflang="' + language + '">' + escape(name) + '</a>').join(' ');
  const alternateTags = [
    ...latexPackageReportLocales.map(({ id, tag: language }) =>
      `  <link rel="alternate" hreflang="${language}" href="${publicUrl(id)}">`),
    `  <link rel="alternate" hreflang="x-default" href="${publicUrl('en')}">`,
  ].join('\n');
  const date = new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'America/Los_Angeles' }).format(tested);
  const sections = engines.map((engine) => {
    const lines = rows.filter((row) => row.engine === engine).map(({ kind, name, outcome, projectCjkFont }) => {
      const projectFontNote = name === 'xeCJK' ? text.xeCjkProjectFont : text.projectCjkFont;
      const note = projectCjkFont ? projectFontNote : outcome === 'shell' ? text.alternative :
        engine === 'xelatex' && outcome === 'failed' ? text.alternatives[name] : '';
      return `        <tr data-kind="${kind}" data-outcome="${outcome}"><th scope="row"><code>${escape(name)}</code></th><td>${text.kinds[kind]}</td><td><span class="${outcome}">${text.outcomes[outcome]}</span>${note ? '<small>' + escape(note) + '</small>' : ''}</td></tr>`;
    }).join('\n');
    return `      <section aria-labelledby="${engine}">
        <h2 id="${engine}">${engineLabel[engine]}</h2>
        <table aria-labelledby="${engine}">
          <thead><tr><th scope="col">${text.name}</th><th scope="col">${text.type}</th><th scope="col">${text.result}</th></tr></thead>
          <tbody>
${lines}
          </tbody>
        </table>
      </section>`;
  }).join('\n');
  const engineOptions = engines.map(engine => `<option value="${engine}">${engineLabel[engine]}</option>`).join('');
  const resultOptions = Object.entries(text.outcomes).map(([outcome, label]) =>
    `<option value="${outcome}">${escape(label)}</option>`).join('');
  return `<!doctype html>
<html lang="${tag}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <title>${escape(text.title)} · FellowEra</title>
  <meta name="description" content="${escape(text.summary)}">
  <meta name="fellowera-tested-build" content="${escape(revision)}">
  <link rel="canonical" href="${publicUrl(locale)}">
${alternateTags}
  <script src="./latex-package-catalog.js" defer></script>
  <style>
    :root { color: #332820; background: #f8efe3; font: 1rem/1.5 system-ui, sans-serif; }
    body { margin: 0 auto; max-width: 53rem; padding: clamp(1rem, 4vw, 2rem); }
    a { color: #794020; text-underline-offset: .18em; }
    a:focus-visible { outline: 2px solid currentColor; outline-offset: 4px; }
    nav { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .75rem 1rem; }
    nav span { display: flex; flex-wrap: wrap; gap: .25rem .75rem; }
    h1 { margin-block: 1.35rem .75rem; font-size: clamp(1.65rem, 5vw, 2.5rem); line-height: 1.1; }
    p { max-width: 76ch; }
    main > p { margin-block: .6rem; }
    details { margin-block: 1rem; }
    summary { cursor: pointer; color: #794020; }
    section { margin-block: 1.4rem; }
    section h2 { margin-block: 0 .5rem; }
    [hidden] { display: none !important; }
    .missing-package { margin-block: 1rem; padding: .65rem 1rem; border-inline-start: 3px solid #a17152; background: #fffaf3; }
    .missing-package h2 { margin: 0 0 .25rem; font-size: 1.05rem; }
    .missing-package p { margin: 0; }
    .catalog-fields { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, .8fr) minmax(0, 1.25fr); gap: .65rem; align-items: end; }
    .catalog-fields label { display: block; margin-block-end: .25rem; font-weight: 600; }
    .catalog-fields input, .catalog-fields select, .catalog-status button {
      color: inherit; background: #fffaf3; border: 1px solid #a78d77; border-radius: .35rem; padding: .44rem .55rem; font: inherit;
    }
    .catalog-fields input, .catalog-fields select { box-sizing: border-box; width: 100%; }
    .catalog-fields :focus-visible, .catalog-status button:focus-visible { outline: 2px solid #794020; outline-offset: 2px; }
    .catalog-status { display: flex; flex-wrap: wrap; align-items: center; gap: .45rem 1rem; margin-block-start: .7rem; }
    .catalog-status p { margin: 0; }
    .catalog-status button { padding: .2rem .55rem; }
    .catalog-status button:enabled { cursor: pointer; }
    .catalog-status button:disabled { opacity: .6; }
    @media (max-width: 40rem) {
      .catalog-fields { grid-template-columns: minmax(0, 1fr); }
    }
    table { width: 100%; border-collapse: collapse; background: #fffaf3; text-align: left; overflow-wrap: anywhere; }
    th, td { padding: .58rem clamp(.36rem, 2vw, 1rem); border-bottom: 1px solid #e8d6c4; vertical-align: top; }
    thead { background: #f0e2d1; }
    small { display: block; }
    .pdf { color: #295640; }
    .shell, .failed { color: #794020; }
    .pending { color: #63564d; }
  </style>
</head>
<body>
  <header><nav><a href="./latex/?lang=${locale}">${escape(text.product)}</a><span>${alternates}</span></nav></header>
  <main>
    <h1>${escape(text.title)}</h1>
    <p>${escape(text.summary)}</p>
    <p id="catalog-fallback">${escape(catalog.find)}</p>
    <div id="package-catalog" role="search" aria-label="${escape(catalog.search)}" hidden>
      <div class="catalog-fields">
        <div>
          <label for="catalog-name">${escape(catalog.search)}</label>
          <input id="catalog-name" type="search" placeholder="minted.sty" spellcheck="false" autocomplete="off" autocapitalize="none">
        </div>
        <div>
          <label for="catalog-engine">${escape(catalog.engine)}</label>
          <select id="catalog-engine"><option value="">${escape(catalog.allEngines)}</option>${engineOptions}</select>
        </div>
        <div>
          <label for="catalog-result">${escape(text.result)}</label>
          <select id="catalog-result"><option value="">${escape(catalog.allResults)}</option>${resultOptions}</select>
        </div>
      </div>
      <div class="catalog-status">
        <p id="catalog-status" role="status" aria-atomic="true" data-count="${escape(catalog.count)}" data-empty="${escape(catalog.empty)}"></p>
        <button id="catalog-clear" type="button" disabled>${escape(catalog.clear)}</button>
      </div>
    </div>
    <div class="missing-package" id="missing-package">
      <h2>${escape(catalog.missing)}</h2>
      <p>${escape(catalog.instructions)}</p>
    </div>
    <details>
      <summary>${text.revision} <code>${revision.slice(0, 8)}</code> · ${text.tested} <time datetime="${tested.toISOString()}">${date}</time></summary>
      <p>${escape(text.intro)}</p>
    </details>
    <div id="package-results">
${sections}
    </div>
  </main>
</body>
</html>
`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [reportPath, revision] = process.argv.slice(2);
  if (!reportPath || !revision) throw new Error('Usage: node tools/render-latex-package-compatibility.mjs <matrix-report.json> <commit>');
  const { packageCompatibilityCases } = await import('../tests/fixtures/latex/package-compatibility.mjs');
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  const summary = summarizePackageCompatibility(report, packageCompatibilityCases, revision);
  for (const { id } of latexPackageReportLocales) {
    await writeFile(new URL('../public/' + latexPackageReportFilename(id), import.meta.url), renderPackageCompatibility(summary, id));
  }
}
