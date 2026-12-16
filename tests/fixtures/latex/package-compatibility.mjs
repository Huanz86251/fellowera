import { PDFDocument, StandardFonts } from 'pdf-lib';
import { readFile } from 'node:fs/promises';

const tex = String.raw;
const paragraph = 'A synthetic observation compares two independent samples. Each value has a separate measurement record.';
const cjk = '同行评议测试';
const cite = '@article{sample, author = {Emilia Sampleauthor}, title = {A synthetic publication}, year = {2025}, journal = {Example Studies}}';
const projectCjkFont = 'NotoSansCJKsc-Regular.otf';
const selectProjectCjkFont = tex`\setCJKmainfont[Path=fonts/]{${projectCjkFont}}`;

// The 58 package identifiers come from the December 6 compatibility handoff. Distinct
// classes follow below. Exercise the package command or environment in the source.
// The Unicode samples honor the packages' engine requirements:
// https://ctan.org/pkg/fontspec, https://ctan.org/pkg/polyglossia,
// https://ctan.org/pkg/unicode-math, and https://ctan.org/pkg/xecjk.
// The ctex sample exercises the Fandol fontset on both Unicode engines.
// https://ctan.org/pkg/ctex
const packages = [
  ['amsmath', '', tex`\begin{align*} a+b&=c \\ 2a&=c-b \end{align*}`],
  ['amssymb', '', tex`The empty set is $\varnothing$ and the domain is $\mathbb{R}$.`],
  ['amsthm', tex`\newtheorem{observation}{Observation}`, tex`\begin{observation}A synthetic result.\end{observation}
\begin{proof}Compare the two samples.\end{proof}`],
  ['mathtools', '', tex`$d\coloneqq\left\lceil 3/2\right\rceil$ defines the test value.`],
  ['bm', '', tex`A bold vector is $\bm{\alpha}+\bm{v}$.`],
  ['physics', '', tex`$\dv{x}{t}+\braket{\psi}{\phi}$`],
  ['siunitx', '', tex`The measured speed is \SI{3.2}{\metre\per\second}.`],
  ['graphicx', '', tex`\scalebox{0.80}{A scaled note.}`],
  ['xcolor', '', tex`\textcolor{red!70!black}{A colored note.}`],
  ['tikz', '', tex`\begin{tikzpicture}\draw[->] (0,0)--(1,0);\draw (0,0) circle (2pt);\end{tikzpicture}`],
  ['pgfplots', tex`\pgfplotsset{compat=1.18}`, tex`\begin{tikzpicture}\begin{axis}\addplot coordinates {(0,0) (1,1)};\end{axis}\end{tikzpicture}`],
  ['caption', tex`\captionsetup{labelfont=bf}`, tex`\begin{table}\centering\caption{Sample caption}\begin{tabular}{l}First\end{tabular}\end{table}`, { printed: ['Sample caption'] }],
  ['subcaption', '', tex`\begin{figure}\centering\begin{subfigure}{.4\linewidth}\rule{1cm}{1cm}\caption{Sample leaf}\end{subfigure}\caption{Sample figure}\end{figure}`],
  ['float', '', tex`\begin{figure}[H]\centering\rule{2cm}{1cm}\caption{A fixed figure}\end{figure}`],
  ['wrapfig', '', tex`\begin{wrapfigure}{r}{.25\linewidth}\rule{1cm}{1cm}\end{wrapfigure}
${paragraph} ${paragraph} ${paragraph}`],
  ['booktabs', '', tex`\begin{tabular}{lr}\toprule Sample & Value\\ \midrule First & 1\\ \bottomrule\end{tabular}`],
  ['multirow', '', tex`\begin{tabular}{ll}\multirow{2}{*}{Sample}&First\\&Second\\\end{tabular}`],
  ['longtable', '', tex`\begin{longtable}{lr}Sample & Value\\\endhead First & 1\\ Second & 2\\\end{longtable}`],
  ['tabularx', '', tex`\begin{tabularx}{.8\linewidth}{lX}Sample & A flexible text column.\\\end{tabularx}`],
  ['threeparttable', '', tex`\begin{threeparttable}\caption{Test table}\begin{tabular}{l}Sample\tnote{a}\\\end{tabular}
\begin{tablenotes}\item[a] A sample-specific note.\end{tablenotes}\end{threeparttable}`],
  ['makecell', '', tex`\begin{tabular}{l}\makecell{First line\\Second line}\\\end{tabular}`],
  ['listings', '', tex`\begin{lstlisting}[language=Python]
print(123)
\end{lstlisting}`, { printed: ['print(123)'] }],
  ['minted', '', tex`\begin{minted}{python}
print(123)
\end{minted}`, { result: 'requires-shell-escape' }],
  ['algorithm2e', '', tex`\begin{algorithm}\KwData{Synthetic input}Record a result.\;\caption{A test plan}\end{algorithm}`],
  ['algorithmicx', tex`\algnewcommand\ReportSample{\item\textbf{Record} a sample.}`,
    tex`\begin{algorithmic}\ReportSample\end{algorithmic}`],
  ['algpseudocode', '', tex`\begin{algorithmic}[1]\If{$x>0$}\State Record the result\EndIf\end{algorithmic}`],
  ['hyperref', '', tex`\href{https://example.invalid/research}{A sample reference.}`],
  ['cleveref', '', tex`\section{Results}\label{sec:results}See \cref{sec:results}.`],
  ['natbib', '', tex`\citet{sample} reported a finding.
\begin{thebibliography}{1}\bibitem[Sampleauthor(2025)]{sample} E. Sampleauthor. A synthetic publication.\end{thebibliography}`],
  ['biblatex', tex`\addbibresource{sample.bib}`, tex`A synthetic source \autocite{sample}.\printbibliography`, {
    packageOptions: '[backend=biber]', files: { 'sample.bib': cite }, printed: ['Sampleauthor', 'A synthetic publication'],
  }],
  ['csquotes', '', tex`\enquote{A quotation from a synthetic source.}`],
  ['geometry', '', tex`\newgeometry{left=26mm,right=26mm}\noindent A synthetic note with a changed text width.`],
  ['fancyhdr', '', tex`\pagestyle{fancy}\fancyhead[C]{Sample running header}A shorter article.`, { printed: ['Sample running header'] }],
  ['titlesec', tex`\titleformat{\section}{\large\bfseries}{\thesection}{1em}{}`, tex`\section{Styled results}A synthetic result.`],
  ['tocloft', tex`\renewcommand{\cftsecfont}{\bfseries}`, tex`\tableofcontents\section{Sample contents}A synthetic note.`],
  ['enumitem', '', tex`\begin{enumerate}[label=\alph*)]\item A synthetic finding.\end{enumerate}`],
  ['microtype', '', tex`A \textls[50]{tracked sample}.`],
  ['lipsum', '', tex`\lipsum[1][1-2]`, { printed: ['Lorem ipsum dolor sit amet'] }],
  ['blindtext', '', tex`\blindtext[1]`],
  ['todonotes', '', tex`A synthetic observation.\todo{Check the sample size.}\listoftodos`],
  ['tcolorbox', '', tex`\begin{tcolorbox}A synthetic note.\end{tcolorbox}`, { printed: ['A synthetic note.'] }],
  ['mdframed', '', tex`\begin{mdframed}A framed sample.\end{mdframed}`],
  ['mhchem', '', tex`The test formula is \ce{H2O}.`, { packageOptions: '[version=4]' }],
  ['chemfig', '', tex`The test molecule is \chemfig{H-O-H}.`],
  ['xurl', '', tex`\url{https://example.invalid/a-long-synthetic-reference-with-lettering-and-digits-00000001}`],
  ['url', '', tex`\url{https://example.invalid/synthetic-reference}`],
  ['babel', '', tex`\foreignlanguage{english}{A synthetic English sample.}`, { packageOptions: '[english]' }],
  ['polyglossia', tex`\setdefaultlanguage{english}\setotherlanguage{german}`, tex`\textgerman{Ein kurzer deutscher Beleg.}`, {
    engine: 'lualatex', printed: ['Ein kurzer deutscher Beleg.'],
  }],
  ['fontspec', tex`\setmainfont{Latin Modern Roman}`, 'A synthetic OpenType font sample.', { engine: 'lualatex' }],
  ['unicode-math', tex`\setmathfont{Latin Modern Math}`, tex`The test expression is $\symbf{v}=\sqrt{2}$.`, { engine: 'lualatex' }],
  ['ctex', '', cjk + '。', { engine: 'xelatex', documentClass: '[UTF8,fontset=fandol]{ctexart}', loadPackage: false, printed: [cjk] }],
  ['xeCJK', tex`\setCJKmainfont{FandolSong-Regular.otf}`, cjk + '。', { engine: 'xelatex', printed: [cjk] }],
  ['appendix', '', tex`\begin{appendices}\section{Sample method}A synthetic appendix.\end{appendices}`],
  ['authblk', tex`\title{A sample manuscript}\author[1]{A. Sample}\affil[1]{Synthetic laboratory}`, tex`\maketitle A synthetic result.`],
  ['setspace', '', tex`\begin{doublespace}${paragraph}\end{doublespace}`],
  ['lineno', '', tex`\linenumbers ${paragraph}\par ${paragraph}\nolinenumbers`],
  ['pdfpages', '', tex`\includepdf[pages=1]{sample-page.pdf}`, { embeddedPdf: true, printed: ['FellowEra included page'] }],
  ['standalone', '', tex`\begin{tabular}{c}\rule{1cm}{1cm}\\[[proof]]\end{tabular}`, {
    documentClass: '[border=4pt,varwidth]{standalone}', loadPackage: false,
  }],
];

const authors = tex`\title{A sample research article}\author{A. Sample}`;
const abstract = tex`\begin{abstract}A short synthetic abstract.\end{abstract}`;
const findings = tex`\section{Results}A synthetic result.`;
const classes = [
  ['elsarticle', '[preprint]{elsarticle}', '', tex`\begin{frontmatter}${authors}${abstract}\end{frontmatter}${findings}`],
  ['acmart', '[sigconf,nonacm]{acmart}', tex`\settopmatter{printacmref=false}`, tex`${authors}
\affiliation{\institution{Synthetic laboratory}\city{Sample city}\country{Canada}}${abstract}\maketitle${findings}`],
  ['revtex4-2', '[aps,prl,reprint]{revtex4-2}', '', tex`${authors}\affiliation{Synthetic laboratory}${abstract}\maketitle${findings}`],
  ['IEEEtran', '[conference]{IEEEtran}', '', tex`${authors}\maketitle${abstract}${findings}`],
  ['llncs', '{llncs}', '', tex`${authors}\institute{Synthetic laboratory}\maketitle${abstract}${findings}`],
];

const defaultPackages = packages.map(([name, preamble, body, details = {}]) => ({ kind: 'package', name, preamble, body, ...details }));
export const handoffPackageNames = defaultPackages.map(({ name }) => name);
export const handoffClassNames = classes.map(([name]) => name);
const qrcode = { kind: 'regression', name: 'qrcode', preamble: '', body: tex`A test code is \qrcode{fellowera-package-compatibility}.` };
const chemfig = defaultPackages.find(({ name }) => name === 'chemfig');
const additionalCases = [
  { ...defaultPackages.find(({ name }) => name === 'ctex'), engine: 'lualatex' },
  { ...defaultPackages.find(({ name }) => name === 'fontspec'), engine: 'xelatex' },
  { ...defaultPackages.find(({ name }) => name === 'unicode-math'), engine: 'xelatex' },
  { kind: 'regression', name: 'unicode-math-filename', engine: 'xelatex', loadPackage: false,
    preamble: tex`\usepackage{unicode-math}
\setmathfont{latinmodern-math.otf}`, body: tex`The test expression is $\symbf{v}=\sqrt{2}$.` },
  qrcode,
  ...['xelatex', 'lualatex'].flatMap(engine => [{ ...qrcode, engine }, { ...chemfig, engine }]),
  ...['ctexbook', 'ctexrep', 'ctexbeamer', 'ctexart'].map(name => ({
    kind: 'class', name, engine: 'xelatex', documentClass: `[UTF8,fontset=none]{${name}}`, loadPackage: false, projectCjkFont: true,
    preamble: tex`${selectProjectCjkFont}
\setCJKsansfont[Path=fonts/]{${projectCjkFont}}`,
    body: name === 'ctexbeamer' ? tex`\begin{frame}${cjk}。 [[proof]]\end{frame}` : cjk + '。',
    printed: [cjk],
  })),
  { kind: 'regression', name: 'xeCJK', engine: 'xelatex', projectCjkFont: true,
    preamble: selectProjectCjkFont, body: cjk + '。', printed: [cjk] },
];

export const packageCompatibilityCases = [
  ...defaultPackages,
  ...classes.map(([name, documentClass, preamble, body]) => ({ kind: 'class', name, documentClass, preamble, body, loadPackage: false })),
  ...additionalCases,
].map((sample, index) => ({ engine: 'pdflatex', result: 'pdf', loadPackage: true, ...sample, marker: 'FEProof' + (index + 1) }));

export function compatibilitySource(sample) {
  const { engine, name, documentClass = '{article}', preamble, body, marker, loadPackage, packageOptions = '' } = sample;
  const packages = loadPackage ? tex`\usepackage${packageOptions}{${name}}` : '';
  const content = body.includes('[[proof]]') ? body.replace('[[proof]]', marker) : body + '\n\n' + marker;
  return tex`% !TeX program = ${engine}
\documentclass${documentClass}
${packages}
${preamble}
\begin{document}
${content}
\end{document}
`;
}

export async function compatibilityFiles(sample, main) {
  const files = { [main]: compatibilitySource(sample), ...sample.files };
  if (sample.projectCjkFont) {
    files['fonts/' + projectCjkFont] = await readFile(new URL('../../../public/engines/pdf-edit/' + projectCjkFont, import.meta.url));
  }
  if (sample.embeddedPdf) {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdf.addPage([240, 180]).drawText('FellowEra included page', { x: 20, y: 120, size: 12, font });
    files['sample-page.pdf'] = await pdf.save();
  }
  return files;
}
