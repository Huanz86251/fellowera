import { chineseFontNotes, chineseFontStyle, chineseStudyExample, chineseArticleBody, sampleFiles, sampleTitle, blueHourFiles, blueHourTitle } from './sample.js';
import { languageStarters } from './languageStarters.js';
import { publisherStarters } from './publisherStarters.js';
import { texEscape } from './sourceSyntax.js';
import { journalFiles, journalTitle } from './journal.js';
import { chineseAcademicFontReference, publicFontVersion } from './publicFont.js';

// TeX needs a non-discardable item to emit the first, otherwise empty, page.
const blank = String.raw`\documentclass{article}
\begin{document}

\thispagestyle{empty}\null
\end{document}
`;

const paper = {
  'main.tex': String.raw`\RequirePackage{fix-cm}
\documentclass[11pt]{article}
\usepackage{amsmath}
\usepackage{booktabs}
\usepackage[hidelinks]{hyperref}
\title{Research manuscript}
\author{Author Name}
\date{}

\begin{document}
\maketitle
\begin{abstract}
State the research question, method, and principal finding.
\end{abstract}
\input{sections/introduction}
\input{sections/methods}
\input{sections/results}
\section{Discussion}
Explain what the results mean and where they may be limited.
\bibliographystyle{plain}
\bibliography{references}
\end{document}
`,
  'sections/introduction.tex': String.raw`\section{Introduction}
Describe the problem and the gap addressed by this study. For an example citation, see \cite{example}.
`,
  'sections/methods.tex': String.raw`\section{Methods}
Describe the data and procedure in enough detail for replication.
`,
  'sections/results.tex': String.raw`\section{Results}
Report the primary result before interpreting it.
`,
  'references.bib': `@book{example,
  author = {Lee, Jordan},
  title = {An Example Reference},
  publisher = {Example Press},
  year = {2024}
}
`,
};

const thesis = {
  'main.tex': String.raw`\RequirePackage{fix-cm}
\documentclass[12pt,oneside]{report}
\usepackage{amsmath}
\usepackage[hidelinks]{hyperref}
\title{Thesis title}
\author{Author Name}
\date{}

\begin{document}
\maketitle
\begin{abstract}
Summarize the research and its contribution.
\end{abstract}
\tableofcontents
\input{chapters/introduction}
\input{chapters/results}
\appendix
\chapter{Supplementary material}
Record details needed to reproduce the work.
\end{document}
`,
  'chapters/introduction.tex': String.raw`\chapter{Introduction}
\section{Research question}
State the question the thesis addresses.
`,
  'chapters/results.tex': String.raw`\chapter{Results}
Explain the main findings in the order you introduce the research questions.
`,
};

const indexedReport = {
  'main.tex': String.raw`\documentclass{article}
\usepackage{makeidx}
\usepackage[acronym]{glossaries}
\makeindex
\makeglossaries
\input{terms}
\title{Instrument calibration report}
\author{Author Name}
\date{}

\begin{document}
\maketitle
\section{Method}
Record a \gls{baseline}\index{baseline measurement} before adjusting
the instrument. Compare the saved \gls{rms} values across trials.
\section{Results}
Describe the observed changes and the conditions of the measurement.
\printglossaries
\printindex
\end{document}
`,
  'terms.tex': String.raw`\newglossaryentry{baseline}{
  name={baseline reading},
  description={Reference measurement recorded before adjustment}
}
\newacronym{rms}{RMS}{root-mean-square}
`,
};

const indexSetup = String.raw`\usepackage{makeidx}
\usepackage[acronym]{glossaries}
\makeindex
\makeglossaries
\input{terms}
`;
const indexNames = String.raw`\renewcommand{\indexname}{主题索引}
\renewcommand{\glossaryname}{术语表}
\renewcommand{\acronymname}{缩略语}
`;
const chineseIndexedBody = String.raw`\begin{document}
\maketitle
\section{校准方法}
记录\gls{baseline}\index{jizhun@基准读数}，再调整仪器。
比较各次测量的\gls{rms}\index{jingdu@精度}。
\section{结果}
记录测量条件与观察到的变化。

` + chineseStudyExample + String.raw`\printglossaries
\printindex
\end{document}
`;
const chineseTerms = String.raw`\newglossaryentry{baseline}{
  name={基准读数},
  sort={jizhun},
  description={调整仪器前记录的参考测量值}
}
\newacronym{rms}{RMS}{均方根}
`;

const chineseHeading = String.raw`\title{}
\author{}
\date{}

`;
const chineseLayout = String.raw`\usepackage[a4paper,margin=24mm]{geometry}
`;

function chineseFiles(indexed, inline = false) {
  const body = indexed ? chineseIndexedBody : chineseArticleBody;
  // Preserve the exact, previously shipped source only for offline subset matching.
  if (inline) {
    const options = String.raw`\PassOptionsToClass{fontset=none}{ctexart}
\documentclass[UTF8,11pt,zihao=false]{ctexart}
`;
    return {
      'main.tex': chineseFontNotes + options + chineseLayout + chineseFontStyle +
        (indexed ? indexSetup + indexNames : '') + chineseHeading + body,
      ...(indexed && { 'terms.tex': chineseTerms }),
    };
  }
  const header = String.raw`\documentclass[UTF8,11pt,zihao=false,fontset=none]{ctexart}
\usepackage{fellowera-zh}
`;
  return {
    'main.tex': header + chineseLayout + chineseHeading + (indexed ? indexSetup : '') + body,
    'fellowera-zh.sty': chineseFontNotes + chineseFontStyle,
    ...(indexed && { 'terms.tex': indexNames + chineseTerms }),
  };
}

const book = {
  'main.tex': String.raw`\RequirePackage{fix-cm}
\documentclass[11pt,openany]{book}
\usepackage[hidelinks]{hyperref}
\title{Book manuscript}
\author{Author Name}
\date{}

\begin{document}
\frontmatter
\maketitle
\chapter{Preface}
Introduce the book and its intended readers.
\tableofcontents
\mainmatter
\input{chapters/first}
\backmatter
\end{document}
`,
  'chapters/first.tex': String.raw`\chapter{First chapter}
\section{Opening}
Begin the chapter here.
`,
};

const notes = String.raw`\RequirePackage{fix-cm}
\documentclass[11pt]{article}
\usepackage{amsmath}
\title{Lecture notes}
\author{Author Name}
\date{}

\begin{document}
\maketitle
\section{Key ideas}
\begin{enumerate}
  \item Record the main idea.
  \item Give a small worked example.
\end{enumerate}
\subsection{Example}
\[
  1 + 2 + \cdots + n = \frac{n(n+1)}{2}.
\]
\end{document}
`;

const math = String.raw`\documentclass[11pt]{amsart}
\usepackage{amssymb}
\newtheorem{theorem}{Theorem}
\title{Mathematics manuscript}
\author{Author Name}

\begin{document}
\begin{abstract}
Describe the result and its setting.
\end{abstract}
\maketitle
\section{Introduction}
\begin{theorem}
The sum of two even integers is even.
\end{theorem}
\begin{proof}
Write the integers as $2a$ and $2b$. Their sum is $2(a+b)$.
\end{proof}
\end{document}
`;

const letter = String.raw`\documentclass[11pt]{letter}
\signature{Author Name}
\address{Your address}
\begin{document}
\begin{letter}{Recipient Name\\Recipient address}
\opening{Dear Recipient,}
Write your letter here.
\closing{Sincerely,}
\end{letter}
\end{document}
`;

const slides = String.raw`\documentclass[aspectratio=169]{beamer}
\title{Research presentation}
\author{Author Name}
\date{}
\begin{document}
\begin{frame}
  \titlepage
\end{frame}
\section{Overview}
\begin{frame}{Research question}
  \begin{itemize}
    \item Describe the problem.
    \item State the main result.
  \end{itemize}
\end{frame}
\end{document}
`;

const homework = {
  'main.tex': String.raw`\documentclass[11pt]{article}
\usepackage{amsmath}
\newif\ifsolutions
\solutionsfalse
\title{Homework assignment}
\author{Student Name}
\date{Course and due date}
\begin{document}
\maketitle
\section*{Instructions}
Show your work and state any assumptions.
\input{problems}
\ifsolutions
  \input{solutions}
\fi
\end{document}
`,
  'problems.tex': String.raw`\section*{Problems}
\begin{enumerate}
  \item Explain the assumptions in your model.
  \item Solve \(2x+3=11\) and verify the result.
\end{enumerate}
`,
  'solutions.tex': String.raw`\section*{Solution key}
\begin{enumerate}
  \item List the assumptions and their implications.
  \item The solution is \(x=4\).
\end{enumerate}
`,
};

const exam = String.raw`\documentclass[11pt]{article}
\usepackage{amsmath}
\title{Exam paper}
\author{Course title}
\date{}
\begin{document}
\maketitle
\noindent Name: \rule{0.45\linewidth}{0.4pt}\hfill Time: 60 minutes
\section*{Instructions}
Show intermediate steps. The total is 20 points.
\begin{enumerate}
  \item (8 points) State the main result and explain when it applies.
  \vspace{1.1in}
  \item (12 points) Solve \(x^2-5x+6=0\) and justify both answers.
  \vspace{1.1in}
\end{enumerate}
\end{document}
`;

const laboratory = String.raw`\documentclass[11pt]{article}
\usepackage{booktabs}
\title{Laboratory report}
\author{Team and section}
\date{}
\begin{document}
\maketitle
\section{Objective}
State the measurement goal and the hypothesis.
\section{Procedure}
List the apparatus, steps and calibration.
\section{Measurements}
\begin{tabular}{lrr}
\toprule
Trial & Reading & Uncertainty \\
\midrule
One & 20.1 & 0.2 \\
Two & 19.9 & 0.2 \\
\bottomrule
\end{tabular}
\section{Conclusion}
Compare the result with the expected value and discuss uncertainty.
\end{document}
`;

const economics = String.raw`\documentclass[11pt]{article}
\usepackage{booktabs}
\title{Economic analysis brief}
\author{Analyst or team}
\date{}
\begin{document}
\maketitle
\section*{Executive summary}
State the decision and the evidence in two or three sentences.
\section*{Indicators}
The numbers below are placeholders for the reporting period.
\par\smallskip\noindent
\begin{tabular}{lrr}
\toprule
Indicator & Prior period & Current period \\
\midrule
Output index & 100.0 & 102.4 \\
Employment index & 100.0 & 101.1 \\
\bottomrule
\end{tabular}
\section*{Interpretation}
Explain the sources, base period and uncertainty.
\section*{Next decision}
List one action and the evidence that would change it.
\end{document}
`;

const memo = String.raw`\documentclass[11pt]{article}
\title{Office memorandum}
\author{}
\date{}
\begin{document}
\maketitle
\begin{tabular}{@{}ll@{}}
To: & Project stakeholders \\
From: & Your team \\
Subject: & Decision requested \\
Date: & Reporting date \\
\end{tabular}
\section*{Purpose}
State the decision in the opening sentence.
\section*{Background}
Give the facts needed to understand the decision.
\section*{Action}
Give the owner, deadline and next step.
\end{document}
`;

const minutes = String.raw`\documentclass[11pt]{article}
\usepackage{booktabs}
\title{Meeting minutes}
\author{Committee or project}
\date{Meeting date}
\begin{document}
\maketitle
\noindent Attendees: list names or roles.
\section*{Agenda}
Record the topics in the order discussed.
\section*{Decisions}
Record what the group agreed to and why.
\section*{Actions}
\begin{tabular}{lll}
\toprule
Action & Owner & Due date \\
\midrule
Prepare the next draft & Project lead & Next meeting \\
\bottomrule
\end{tabular}
\end{document}
`;

const resume = String.raw`\documentclass[11pt]{article}
\usepackage[hidelinks]{hyperref}
\pagestyle{empty}
\begin{document}
\begin{center}
  {\Large\bfseries Your Name}\\
  Your field \quad \href{mailto:your.email@example.org}{your.email@example.org}
\end{center}
\section*{Education}
Degree, Institution \hfill Year
\section*{Experience}
\textbf{Role, organization} \hfill Dates

Describe an outcome and how you contributed to it.
\section*{Selected projects}
Project name and a one-sentence description.
\section*{Skills}
List relevant methods, languages or tools.
\end{document}
`;

const luaLab = {
  'main.tex': String.raw`% !TeX program = LuaLaTeX
\documentclass{article}
\title{Reproducible lab report}
\author{Author name}
\date{}
\begin{document}
\maketitle
\section{Measurements}
Record the measurement unit and explain how you collected the observations.

\section{Result}
The mean reading is \directlua{tex.sprint(dofile("analysis/mean.lua"))}.
\end{document}
`,
  'analysis/mean.lua': `-- Replace these readings with your observations, then compile the document.
local readings = {48, 50, 52}
local sum = 0
for _, reading in ipairs(readings) do
  sum = sum + reading
end
return sum / #readings
`,
};

const chineseTemplateAssets = publicFontVersion(chineseAcademicFontReference).assets
  .map(({ path, source }) => ({ path, filename: source.split('/').at(-1) }));

export const templates = [
  { id: 'blank', category: 'starter', title: ['空白文档', 'Blank document'], detail: ['从一张空白页开始。', 'Start with an empty page.'], className: 'article', files: blank },
  { id: 'paper', category: 'research', title: ['研究论文', 'Research article'], detail: ['摘要、引言、方法、结果和参考文献。', 'Abstract, methods, results, and bibliography.'], className: 'article', files: paper },
  { id: 'journal', category: 'research', title: ['IEEE 双栏论文', 'IEEE two-column'], detail: ['包含公式、表格和交叉引用的示例。', 'Equations, a validation table, and citations.'], className: 'IEEEtran', files: journalFiles, projectName: journalTitle },
  ...publisherStarters,
  ...languageStarters,
  { id: 'zh', category: 'research', title: ['中文论文', 'Chinese article'], detail: ['宋体正文、黑体标题。导出的源码包带上两款字体。', 'Serif body and bold sans-serif headings, with both fonts in the source ZIP.'], className: 'ctexart', files: chineseFiles(false), projectName: '未命名项目', useProjectTitle: true, engine: 'xelatex', assets: chineseTemplateAssets, publicFont: chineseAcademicFontReference },
  { id: 'zh-indexed-report', category: 'research', title: ['中文索引报告', 'Chinese indexed report'], detail: ['主题索引按拼音键排序，含术语表与缩略语。', 'Pinyin sort keys, glossary and acronyms.'], className: 'ctexart', files: chineseFiles(true), projectName: '仪器校准报告', useProjectTitle: true, engine: 'xelatex', assets: chineseTemplateAssets, publicFont: chineseAcademicFontReference },
  { id: 'thesis', category: 'research', title: ['学位论文', 'Thesis'], detail: ['目录、分文件章节和附录。', 'Contents, chapter files, and an appendix.'], className: 'report', files: thesis },
  { id: 'indexed-report', category: 'research', title: ['索引与术语表报告', 'Indexed report'], detail: ['包含主题索引、术语定义和缩略语。', 'Subject index, glossary definitions, and acronyms.'], className: 'article', files: indexedReport },
  { id: 'math', category: 'research', title: ['数学论文', 'Mathematics paper'], detail: ['AMS 文档类，含定理与证明。', 'AMS class with a theorem and proof.'], className: 'amsart', files: math },
  { id: 'book', category: 'starter', title: ['书稿', 'Book manuscript'], detail: ['前言、目录和独立章节文件。', 'Preface, contents, and separate chapter files.'], className: 'book', files: book },
  { id: 'notes', category: 'education', title: ['讲义', 'Lecture notes'], detail: ['章节、列表和行间公式。', 'Sections, lists, and displayed equations.'], className: 'article', files: notes },
  { id: 'slides', category: 'research', title: ['科研演示', 'Research slides'], detail: ['宽屏标题页和内容幻灯片。', 'Widescreen title and content slides.'], className: 'beamer', files: slides },
  { id: 'homework', category: 'education', title: ['课程作业', 'Homework assignment'], detail: ['题目与可选答案分文件。', 'Exercises and a separate optional solution key.'], className: 'article', files: homework },
  { id: 'exam', category: 'education', title: ['考试试卷', 'Exam paper'], detail: ['姓名栏、分值与答题空间。', 'Name field, marks and answer space.'], className: 'article', files: exam },
  { id: 'lab', category: 'research', title: ['实验报告', 'Laboratory report'], detail: ['目的、步骤、测量数据与不确定度。', 'Objective, procedure, measurements and uncertainty.'], className: 'article', files: laboratory },
  { id: 'lua-lab', category: 'research', title: ['可复现实验报告', 'Reproducible lab report'], detail: ['修改独立 Lua 文件中的读数，编译时自动更新平均值。', 'Edit the readings in a separate Lua file to recalculate the mean.'], className: 'article', files: luaLab, engine: 'lualatex' },
  { id: 'economics', category: 'business', title: ['经济分析简报', 'Economic analysis brief'], detail: ['摘要、指标对比及决策建议。', 'Executive summary, indicator table and decision.'], className: 'article', files: economics },
  { id: 'memo', category: 'business', title: ['办公备忘录', 'Office memorandum'], detail: ['收件人、事项、背景和下一步。', 'Recipients, purpose, background and action.'], className: 'article', files: memo },
  { id: 'minutes', category: 'business', title: ['会议纪要', 'Meeting minutes'], detail: ['议程、决定和责任人表格。', 'Agenda, decisions and owners of action items.'], className: 'article', files: minutes },
  { id: 'resume', category: 'business', title: ['简历', 'Resume'], detail: ['教育、经历、项目和技能。', 'Education, experience, projects and skills.'], className: 'article', files: resume },
  { id: 'letter', category: 'business', title: ['正式信函', 'Formal letter'], detail: ['地址、称呼和签名。', 'Addresses, salutation, and signature.'], className: 'letter', files: letter },
  { id: 'sample', category: 'starter', title: ['FellowEra 快速入门', sampleTitle], detail: ['使用指南', 'Workspace guide'], className: 'article', files: sampleFiles, projectName: sampleTitle },
  { id: 'blue-hour', category: 'starter', title: ['示例 · 暮光观测', 'Sample · Blue Hour'], detail: ['带公式与观测表格的成稿。', 'A finished example with an observation table.'], className: 'article', files: blueHourFiles, projectName: blueHourTitle },
];

export const templateSearchTerms = ['IEEE', 'homework', 'assignment', '作业', ...templates.flatMap(({ title }) => title)];

export function findTemplate(kind) {
  return templates.find(({ id }) => id === kind);
}

function setChineseTitle(files, title) {
  files['main.tex'] = files['main.tex'].replace('\\title{}', () => '\\title{\\sffamily\\bfseries ' + texEscape(title) + '}');
}

export function templateProject(kind, title) {
  const entry = findTemplate(kind) ?? templates[0];
  const projectTitle = title || entry.projectName || entry.title[1];
  const files = typeof entry.files === 'string' ? { 'main.tex': entry.files } : { ...entry.files };
  if (entry.useProjectTitle) setChineseTitle(files, projectTitle);
  return {
    main: 'main.tex',
    title: projectTitle,
    engine: entry.engine ?? 'pdflatex',
    ...(entry.publicFont && { publicFont: entry.publicFont }),
    files,
  };
}

export function isChineseTemplateStarter(project) {
  // Keep exact starter recognition separate from eligibility for prose edits.
  if (project.publicFont !== chineseAcademicFontReference || project.engine !== 'xelatex' || project.main !== 'main.tex' ||
      typeof project.title !== 'string' || !/^[\x20-\x7E\p{Script=Han}\u3000-\u303F\uFF00-\uFFEF]+$/u.test(project.title)) return false;
  const files = chineseFiles(Object.hasOwn(project.files, 'terms.tex'), !Object.hasOwn(project.files, 'fellowera-zh.sty'));
  setChineseTitle(files, project.title);
  return Object.keys(project.files).length === Object.keys(files).length &&
    Object.entries(files).every(([path, source]) => project.files[path] === source);
}

// Preserve TeX control words, environments, grouping and special syntax. A title,
// paragraph, caption or table cell may change without changing the font setup.
function templateStructure(text) {
  return text.replace(/\\(?:begin|end)\{[^{}]*\}|\\(?:[a-zA-Z@]+|.)|[^\\{}%#^$&_~]+/gu,
    token => token.startsWith('\\') ? token + ' ' : '');
}

export function canTypesetWithTemplateFonts(project, coverage) {
  if (project.publicFont !== chineseAcademicFontReference || project.engine !== 'xelatex' || project.main !== 'main.tex') return false;
  const source = project.files['main.tex'];
  if (typeof source !== 'string') return false;
  if (!isChineseTemplateStarter(project)) {
    const indexed = Object.hasOwn(project.files, 'terms.tex');
    if (indexed && !source.includes(indexSetup)) return false;
    const files = chineseFiles(indexed);
    if (Object.keys(project.files).length !== Object.keys(files).length ||
        Object.entries(files).some(([name, text]) => name !== project.main && project.files[name] !== text)) return false;
    setChineseTitle(files, '');
    const starter = files[project.main];
    const header = starter.slice(0, starter.indexOf('\\title{'));
    if (!source.startsWith(header) || templateStructure(source) !== templateStructure(starter)) return false;
  }
  for (const char of source) {
    const point = char.codePointAt(0);
    if (point >= 128 && !(coverage.charCodeAt(point >> 3) & (1 << (point & 7)))) return false;
  }
  return true;
}

export const publisherTemplates = [
  ['Elsevier', 'https://www.elsevier.com/researcher/author/policies-and-guidelines/latex-instructions'],
  ['IEEE', 'https://journals.ieeeauthorcenter.ieee.org/create-your-ieee-journal-article/authoring-tools-and-templates/tools-for-ieee-authors/ieee-article-templates/'],
  ['IEEEtran (CTAN)', 'https://ctan.org/pkg/ieeetran'],
  ['ACM', 'https://sigplan-pages.sigplan.hosting.acm.org/Resources/Author/'],
  ['Springer Nature', 'https://www.springernature.com/gp/authors/campaigns/latex-author-support'],
  ['AMS', 'https://ctan.org/pkg/amscls'],
];
