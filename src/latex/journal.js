export const journalTitle = 'Field Sensor Calibration';

export const journalFiles = {
  'main.tex': String.raw`\documentclass[journal]{IEEEtran}
\usepackage{amsmath}
\usepackage{booktabs}
\usepackage[hidelinks,bookmarksopen]{hyperref}
\title{Field Sensor Calibration}
\author{Mira Chen and Alex Rivera}
\begin{document}
\maketitle
\begin{abstract}
We report a reproducible method for removing the dark offset in field photometers.
\end{abstract}
\begin{IEEEkeywords}
Calibration, photometry, uncertainty.
\end{IEEEkeywords}
\input{sections/method}
\clearpage
\input{sections/results}
\bibliographystyle{IEEEtran}
\bibliography{references}
\end{document}
`,
  'sections/method.tex': String.raw`\section{Calibration method}
\label{sec:method}
We fit a straight line to dark and illuminated reference readings~\cite{rivera2025}.
For reading $r$ and mean dark offset $\bar{d}$, we define
\begin{equation}
  \widehat{L} = g(r - \bar{d}),
  \label{eq:calibration}
\end{equation}
where $g$ is the reference calibration gain.
See Section~\ref{sec:results} for the validation run.
`,
  'sections/results.tex': String.raw`\section{Independent validation}
\label{sec:results}
We used Equation~\eqref{eq:calibration} before comparing against our reference instrument.
\begin{table}[!ht]
\caption{Independent validation readings}
\label{tab:validation}
\centering
\begin{tabular}{lr}
\toprule
Instrument & Median reading \\
\midrule
Reference & 42 lux \\
Calibrated & 43 lux \\
\bottomrule
\end{tabular}
\end{table}
The independent validation marker appears on this page.
Table~\ref{tab:validation} summarizes the result.
`,
  'references.bib': String.raw`@book{rivera2025,
  author    = {Rivera, Alex},
  title     = {Practical Calibration Notes},
  year      = {2025},
  publisher = {Example Laboratory}
}
`,
};
