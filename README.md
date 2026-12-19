# FellowEra

**Write a paper, check its evidence, and decide which suggested changes belong in the final draft.**

FellowEra brings a LaTeX editor, a PDF reader, spreadsheet and JSON tools, and a diagram editor into the browser. You can work with local files on your own. For a shared cloud project, invite a collaborator or connect an AI assistant to the projects you choose.

[Open FellowEra](https://fellowera.com/) · [Learn LaTeX with seven projects](https://fellowera.com/learn/latex/) · [Try the LaTeX editor](https://fellowera.com/latex/) · [Watch the captioned walkthrough](https://fellowera.com/latex-mcp/) · [Contribute](CONTRIBUTING.md)

## Try one sentence

In our [sample paper](public/media/orchard-study.zip), two groups of trees flower after an average of 18 and 15 days. The author writes, “The change was large.” What would you write instead?

1. Download the sample ZIP and import it in the [LaTeX editor](https://fellowera.com/latex/). Open `main.tex` and compile the paper.
2. Find the numbers on line 6. Compare them with the wording on line 7 and the result in the PDF.
3. Try “Group A took three days longer to flower than group B.” Recompile and check the sentence in context.

You can do that yourself. To try a review with an AI assistant, save a copy of the original as a cloud project named **Orchard Study**. Follow the [connection guide](https://fellowera.com/latex-mcp/#connect), share only that project, and enable proposals. Try this prompt.

> In Orchard Study, compare the two means. Cite the file and line. Propose a more precise sentence to replace “The change was large.” Leave the saved source unchanged.

Open the proposal in FellowEra. Check the wording against the numbers, then decide whether to accept it. Direct editing is a separate permission that lets an assistant save changes immediately.

## What you can do

| Start with | Try this |
| --- | --- |
| A LaTeX project | Edit multiple files, compile a PDF in the browser, inspect diagnostics, and check citations against BibTeX entries. |
| A PDF | Read and annotate pages, compare revisions, run OCR on a scan, or export selected pages. |
| A spreadsheet or CSV | Check values and headers, filter rows, and export a worksheet or selected range. |
| JSON or JSON Lines | Follow a nested value, inspect records in a table, compare versions, and export fields to a spreadsheet. |
| A sketch or dataset | Draw a figure in Diagram Studio and export a cropped image or editable slides. |
| A shared manuscript | Read comments and shared evidence, discuss a passage, and review suggestions against the saved revision. |

The interface supports 30 locales. Local file workflows run in your browser. Cloud collaboration, external lookups and AI connections can send data to other services. Check [what is shared](https://fellowera.com/privacy/) before using unpublished work.

## Run the project

Use Node.js 24 LTS and npm. The browser workspaces can run locally without a production account.

```sh
npm ci
npm run dev
```

Open the local address printed by Vite. For the LaTeX compiler, install curl and tar, then run `npm run latex:assets` once with network access and restart the dev server. With the assets available, `npm run build` creates the static site in `dist/`.

The static build runs separately from the account, collaboration and remote MCP services. See the [development guide](docs/DEVELOPMENT.md) for those boundaries and local checks.

## Work on FellowEra

- [Contribute a translation, example, bug report or patch](CONTRIBUTING.md)
- [Convert Office files, archive PDFs and work with YAML locally](docs/LOCAL_CONVERTERS.md)
- [Explore the browser editor and compiler](docs/LATEX_WORKBENCH.md)
- [Connect an MCP client](docs/FELLOWERA_MCP_CLIENTS.md) or [look up a tool](public/media/fellowera-mcp-tools.md)
- [Find the code for a feature](docs/PROJECT_MAP.generated.md)
- [Report a sensitive issue privately](SECURITY.md)

## License

FellowEra's original application code is available under the [GNU Affero General Public License, version 3](LICENSE) (AGPL-3.0-only). [Third-party components](THIRD_PARTY.md) retain their own licenses.

## What I hope we can build together

I want a student writing a first paper in their own language to be able to sit down with a browser, turn a table of results into a figure, and show a reviewer exactly where a claim came from. I want the reviewer to be able to point to one sentence and ask a question without losing the context. When an AI assistant helps, the author should be able to see what changed, check the evidence, and make the final call.

There are gaps I cannot see from my own desk. A font that works on my computer may leave a blank square in your name. A translated button may be technically correct and still make no sense to a first-time reader. A publisher's template may be the first one that breaks a particular figure.

If you have ten minutes, try one task in the language you use every day. [Tell us where you had to stop](https://github.com/Huanz86251/fellowera/issues/new/choose), what you expected, and what would have helped. A single sentence, a small invented example, or a better translation is a real contribution. You do not need to write code.

I hope people who help shape FellowEra can also study it, run it themselves, and keep improving it together. Thank you for bringing your experience to the project.

— The creator of FellowEra
