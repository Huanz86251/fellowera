// Original starting points using TeX Live classes. The publisher links in
// the gallery remain the source for venue-specific submission requirements.
const elsarticle = String.raw`\documentclass[preprint,12pt]{elsarticle}
\usepackage{etoolbox}
\begin{document}
\begin{frontmatter}
\title{An example of repeatability in field measurements}
\author{A. Researcher}
\affiliation{organization={Department of Engineering},city={Bristol},country={United Kingdom}}
\begin{abstract}
Repeat measurements help distinguish noise from a trend. This example reports two readings and their mean.
\end{abstract}
\begin{keyword}
repeatability \sep field measurements
\end{keyword}
\end{frontmatter}
\section{Method}
We take two readings in the same conditions.
\section{Results}
The sample mean is $\bar{x}=(1.8+2.2)/2=2.0$.
\end{document}
`;

const acmart = String.raw`\documentclass[manuscript,review,anonymous]{acmart}
\setcopyright{none}
\settopmatter{printacmref=false}
\begin{document}
\title{Keyboard navigation in a research notebook}
\author{A. Researcher}
\affiliation{\institution{Example University}\city{Bristol}\country{United Kingdom}}
\email{author@example.org}
\begin{abstract}
We compare two ways of navigating a notebook without a mouse. The example uses the same task in both conditions.
\end{abstract}
\keywords{keyboard navigation, accessibility}
\maketitle
\section{Task}
Participants open the most recent draft and move to its bibliography.
\section{Evaluation}
Report the number of keystrokes and the time to complete each task.
\end{document}
`;

const llncs = String.raw`\documentclass[runningheads]{llncs}
\usepackage[T1]{fontenc}
\begin{document}
\title{A compact example of a reproducible experiment}
\titlerunning{A reproducible experiment}
\author{A. Researcher}
\authorrunning{A. Researcher}
\institute{Example University, Bristol, United Kingdom\\
\email{author@example.org}}
\maketitle
\begin{abstract}
A repeatable experiment needs a clear protocol and a measurable outcome.
This example describes how to report both.
\keywords{Experimental design \and Reproducibility}
\end{abstract}
\section{Protocol}
Record each setting and repeat the same experiment three times.
\section{Findings}
Report the mean and range of the measurements.
\end{document}
`;

export const publisherStarters = [
  { id: 'elsarticle', category: 'research', title: ['Elsevier', 'Elsevier'], className: 'elsarticle',
    detail: ['frontmatter · keyword · preprint', 'frontmatter · keyword · preprint'], files: elsarticle },
  { id: 'acmart', category: 'research', title: ['ACM', 'ACM'], className: 'acmart',
    detail: ['manuscript · review · anonymous', 'manuscript · review · anonymous'], files: acmart },
  { id: 'llncs', category: 'research', title: ['Springer LNCS', 'Springer LNCS'], className: 'llncs',
    detail: ['runningheads · keywords', 'runningheads · keywords'], files: llncs },
];
