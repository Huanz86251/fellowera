# Contributing to FellowEra

You can help with a single example. Use a fictional document, remove identifying details, and tell us what you expected. If explaining a problem is easier in another language, please use it.

## Pick a first task

| Time | Try it | What helps us act on it |
| --- | --- | --- |
| 5 minutes | Open a tool in your preferred language. Follow the labels to export a file. | Send the exact label, your alternative, and the action you expected. |
| 10 minutes | Import [Orchard Study](public/media/orchard-study.zip). Add a fictional author with accents or a non-Latin name. Compile the paper. | Tell us the browser, operating system, script, compiler and first character that displayed incorrectly. |
| 15 minutes | Make a tiny CSV with a leading zero, a decimal and a quoted comma. Open it and export it again. | Share the invented rows and identify the first value that changed unexpectedly. |
| 20 minutes | Ask an AI client to propose a change on a disposable project. Compare the saved file before and after. | Tell us whether you could see the evidence and distinguish a proposal from a saved edit. Never include an access token. |

[Open an issue](https://github.com/Huanz86251/fellowera/issues/new/choose) for ordinary feedback. Search existing issues first. For private reports, follow [SECURITY.md](SECURITY.md).

## Trace a problem to the code

If you see a problem on the hosted site, note the date and time zone. If possible, open [the deployment record](https://fellowera.com/version.json) when the issue occurs and include its commit. A previously opened tab may still be using older assets. Include the build identifier shown under Help → About FellowEra in the LaTeX editor if available. For a local checkout, run `git rev-parse --short HEAD`.

To investigate, start with the [component map](docs/PROJECT_MAP.generated.md). Add the smallest example that fails to the relevant test suite. Link the issue, test and fix in the pull request. Once a fix is deployed, record the deployed revision and recheck the original steps on that version.

## Write for an international audience

Start with plain English for product copy, documentation, examples and demo files. Use an English interface for general screenshots and walkthroughs. When illustrating a translation or reporting a language-specific problem, show that language.

For shared tool links, use `toolHref` from `src/app/web-locales.js`. For example, `toolHref('compress-pdf')` opens [Compress PDF in English](https://fellowera.com/compress-pdf-en.html). Some older URLs without a language suffix open the Simplified Chinese version. Check links in a fresh browser session and verify that choosing another language still works.

## Work on a translation

Start with `src/app/web-locales.js`. English and Simplified Chinese often appear together in the source. The other interface dictionaries live in `src/app/locales/`. Some LaTeX features have their own copy files under `src/latex/`.

```sh
npm ci
npm run locale:coverage -- ar pdf
npm run locale:coverage -- ja latex
```

The reports identify static messages that may fall back to English. Check the text in the running interface, preserve placeholders, and test narrow screens. For right-to-left languages, check punctuation and mixed file names. Start with one workflow, such as the labels in a PDF comparison report.

## Send a code change

1. Fork this repository and create a short branch for one change.
2. Follow [the development guide](docs/DEVELOPMENT.md). Give us a small way to reproduce the original behavior.
3. Add or update the closest test and run it. Include the commands and results in the pull request. For a visual change, include a screenshot using sample data.
4. List any new dependencies, fonts, test files or assets with their origin and redistribution terms. Leave generated builds and local data out of the commit.

Contribute only work you have the right to share under the license that applies to the file. Keep upstream copyright and license notices intact. Please be specific and kind in reviews.
