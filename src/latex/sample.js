export const sampleTitle = 'FellowEra Quick Start';

const sampleBibliography = String.raw`@book{boyce2014,
  author = {Boyce, Peter R.},
  title = {Human Factors in Lighting},
  publisher = {CRC Press},
  year = {2014}
}
`;

export const sampleFiles = {
  'main.tex': String.raw`\RequirePackage{fix-cm}
\documentclass[12pt]{article}
\usepackage[a4paper,margin=24mm]{geometry}
\usepackage{xcolor}
\usepackage{booktabs}
\usepackage{amsmath}
\definecolor{ink}{HTML}{203038}
\definecolor{accent}{HTML}{19654F}
\setlength{\parindent}{0pt}
\setlength{\parskip}{6pt}

\begin{document}
\pagestyle{empty}
\raggedright
\color{ink}
{\small\sffamily\bfseries\color{accent} SAMPLE PROJECT \hfill LATEX WORKBENCH}
\vspace{0.25em}
{\color{accent}\hrule}
\vspace{1.5em}

{\Huge\bfseries FellowEra Quick Start\par}
This is an editable sample. Choose \textbf{New project} to start your own document.

\section{Write your first sentence}
Click the title or the green sentence in the PDF. Type a few words and choose the check mark to apply the edit. Select text to make it bold or change its size.

\color{accent}
Change this sentence to describe your project.

\color{ink}

To edit the source, open \texttt{main.tex}. Choose \textbf{Compile} to refresh the PDF.

\section{Start a new project}
Choose \textbf{New project} at the top. Pick \textbf{Blank document} or a template, give your project a name and select \textbf{Create project}. For a blank page, start on the empty line in \texttt{main.tex}.

% This section lives in a separate source file.
\input{sections/results}

% BibTeX lists the sources cited in the text.
\bibliographystyle{plain}
\bibliography{references}
\end{document}
`,
  'sections/results.tex': String.raw`\section{Add a reference}
To cite a book, place the cursor in your source and open \textbf{Insert reference}. Choose \textbf{Citations}, search for \texttt{boyce2014}, select the book and choose \textbf{Insert and compile}.

Here, the citation to Boyce~\cite{boyce2014} uses a book listed in \texttt{references.bib}.
Table~\ref{tab:readings} shows sample readings from an evening walk.

\begin{table}[htbp]
\centering
\caption{Illuminance after sunset}
\label{tab:readings}
\vspace{0.4em}
\begin{tabular}{lrr}
\toprule
Stage & Minutes & Illuminance \\
\midrule
Sunset & 0 & 320 lux \\
Early twilight & 6 & 185 lux \\
Blue hour & 12 & 94 lux \\
\bottomrule
\end{tabular}
\end{table}

Choose \textbf{Labels} to refer to the table by its key, \texttt{tab:readings}. The number updates when you move the table. Try changing a value in \texttt{sections/results.tex}.
`,
  'references.bib': sampleBibliography,
};

export const blueHourTitle = 'Measuring the Blue Hour';

export const blueHourFiles = {
  'main.tex': String.raw`\documentclass[11pt]{article}
\usepackage[a4paper,margin=24mm]{geometry}
\usepackage{amsmath}
\usepackage{xcolor}
\usepackage{booktabs}
\definecolor{ink}{HTML}{203038}
\definecolor{accent}{HTML}{285D52}
\setlength{\parindent}{0pt}
\setlength{\parskip}{6pt}

\begin{document}
\color{ink}
{\small\sffamily\color{accent} FIELD NOTES \hfill OPTICS LAB}
\vspace{0.25em}
\hrule
\vspace{1.8em}

{\Huge\bfseries Measuring the Blue Hour\par}
\vspace{0.35em}
{\large A short report on evening daylight\par}
\vspace{0.35em}
Mira Chen \hfill October 2026

\vspace{1.35em}
\section{Overview}
We measured the change in sky brightness from sunset through civil twilight.
The observations were made from a fixed position with a clear western horizon.

\section{Method}
A calibrated light meter recorded illuminance every six minutes.
The normalized response uses the first measurement as its reference:
\begin{equation}
  r(t) = \frac{E(t)}{E(0)}.
\end{equation}

\input{sections/results}

\section{Notes}
The measurements describe one clear evening.
Cloud cover and reflected light can change the curve.
A second session would make it possible to compare the two effects.

\end{document}
`,
  'sections/results.tex': String.raw`\section{Results}
The readings fall quickly in the first part of the observation period.
Table~\ref{tab:readings} records the three sample points.

\begin{table}[htbp]
\centering
\caption{Illuminance after sunset}
\label{tab:readings}
\vspace{0.4em}
\begin{tabular}{lrr}
\toprule
Stage & Minutes & Illuminance \\
\midrule
Sunset & 0 & 320 lux \\
Early twilight & 6 & 185 lux \\
Blue hour & 12 & 94 lux \\
\bottomrule
\end{tabular}
\end{table}
`,
  'references.bib': sampleBibliography,
};

export const chineseFontNotes = String.raw`% 正文用思源宋体，标题和粗体用思源黑体。
% Noto Serif CJK SC sets the body. Noto Sans CJK SC Bold sets headings and bold text.
`;
export const chineseFontStyle = String.raw`\setCJKmainfont[Path=fonts/,BoldFont=NotoSansCJKsc-Bold.otf,ItalicFont=NotoSansCJKsc-Bold.otf,SlantedFont=NotoSansCJKsc-Bold.otf,BoldItalicFont=NotoSansCJKsc-Bold.otf,BoldSlantedFont=NotoSansCJKsc-Bold.otf]{NotoSerifCJKsc-Regular.otf}
\setCJKsansfont[Path=fonts/,BoldFont=NotoSansCJKsc-Bold.otf,ItalicFont=NotoSansCJKsc-Bold.otf,SlantedFont=NotoSansCJKsc-Bold.otf]{NotoSansCJKsc-Bold.otf}
\setCJKmonofont[Path=fonts/]{NotoSerifCJKsc-Regular.otf}
`;

export const chineseStudyExample = String.raw`\section{测量示例}
本例演示如何在一篇报告中记录可复查的观测结果。先在同一位置放置传感器，让仪器稳定后记录初始读数，再按固定间隔记录后续读数。每一行都保留测量时间和单位，以便他人在重做实验时核对顺序。这里的数据只用于演示排版，正式报告应交代仪器型号、环境条件与重复次数。

\noindent\textsf{记录约定}：用 \texttt{读数 E(t)} 表示测量值。令初始读数为 $E(0)$，相对读数写为
\begin{equation}
  r(t) = \frac{E(t)}{E(0)}.
\end{equation}

\begin{table}[htbp]
\centering
\caption{三次示例读数}
\begin{tabular}{lrr}
\hline
时间 / min & 照度 / lux & 相对读数 \\
\hline
0  & 320 & 1.00 \\
6  & 185 & 0.58 \\
12 & 94  & 0.29 \\
\hline
\end{tabular}
\end{table}

读表时，先区分瞬时变化与可以重复的趋势。若某一次观测偏离其余数据，应回查原始记录和当时的环境，而不是直接删掉该行。下一轮可以沿用同一表格，并增加误差范围与备注。正文里的英文缩写、数值和中文标点会与公式一起编译，方便统一检查报告的格式。 归档前要把校准说明和原始表格一起保存。若图表由程序生成，还应写明数据文件和程序的版本，使读者能够从原始测量复现最后的结论。
`;

export const chineseArticleBody = String.raw`\begin{document}
\maketitle
\section{引言}
在这里开始写作。

` + chineseStudyExample + String.raw`\end{document}
`;
