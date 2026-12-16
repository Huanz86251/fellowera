export function nativeSyncProject(font) {
  return { title: '河口观测与校准', engine: 'xelatex', main: 'report/main.tex', files: {
    'report/main.tex': String.raw`\documentclass[twocolumn]{article}
\usepackage{fontspec}
\usepackage{amsmath}
\setmainfont[Path=../fonts/]{NotoSansCJKsc-Regular.otf}
\begin{document}
\section{摘要}
基线只出现在主文件。
\clearpage
\input{chapters/data}
\clearpage
\input{../chapters/data}
\end{document}
`,
    'report/chapters/data.tex': String.raw`\section{港口观测}\label{sec:inner}
本地章节保留了中文正文和字词。
\[
142 + 7 = 149
\]
重复的校准记录。
`,
    'chapters/data.tex': '\ufeff' + String.raw`\section{上游观测}\label{sec:outer}
外层同名文件中的中文句子。
\[
142 + 7 = 149
\]
重复的校准记录。
\par 参见第 \pageref{sec:inner} 页。
`,
    'fonts/NotoSansCJKsc-Regular.otf': font,
  } };
}
