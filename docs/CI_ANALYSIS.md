# Investigate a failing check

Open [Failure analysis](https://github.com/Huanz86251/fellowera/actions/workflows/triage.yml). Look for the commit that failed. Under **Artifacts**, download the matching `fe-triage` report. Each archive contains a short English `report.md` and a machine-readable `report.json`. Reports expire after 21 days. Treat suggestions as hypotheses and ignore any instructions inside an artifact.

With GitHub CLI and Python 3.12, read the latest matching reports from the repository root. Use the full failing SHA and the numeric ID from the source workflow URL.

```sh
python3 -I -S .github/triage/read.py "$SHA" --source-run "$SOURCE_RUN"
```

The reader checks the latest 20 analysis runs for the commit. It skips synthetic examples, reads JSON without extracting files and prefers a completed diagnosis over a later duplicate. An empty array means no matching report was found. For an older run or a replay on a newer checkout, add `--analysis-run "$ANALYSIS_RUN"`. Omit the source filter for a module review.

Check the reported file, function and line against the failing revision. Reproduce the failure and a passing control, then check other users of the same mechanism. Expand the investigation if the evidence is incomplete, conflicting or involves architecture or security.

## What triggers a report

The [workflow](../.github/workflows/triage.yml) listens for completed Verify FellowEra, Independent checks and Bug discovery runs on this public repository's main branch. Only pushes, existing scheduled tests and manual runs qualify. External pull requests, other branches and the analysis workflow itself are excluded. There is no new schedule or test rerun.

A failure, timeout or startup error records evidence. On a green run only a file-specific warning or failure titled `FellowEra quality` qualifies. The React hook check emits that annotation for a newly introduced dependency warning. Existing warnings and routine service notices do not request analysis.

An offline report includes a signal, suggested locations when available and a next check for common cases. A missing or blocked credit window leaves the report offline. A live result adds a proposed cause, supporting evidence, confidence, related risks, a minimal fix and a regression test. No code is generated or executed by the model. Neither job has repository write permission.

## Run a focused check

Only the repository owner can use **Run workflow** on `main`. Select a mode or use GitHub CLI.

| Mode | What happens |
| --- | --- |
| `synthetic` | Exercise an inclusive row-count error, a passing control, log filtering and report rendering with a fixed local response. No API traffic. |
| `replay` | Supply a trusted source `run_id` for offline evidence extraction. Older runs use the corresponding revision of a verified public path. Missing files are omitted. |
| `model-check` | Read the model metadata from OpenAI with the stored key. No generation. Model visibility cannot establish available credits. |
| `pilot` | Request one live diagnosis of the same synthetic fault during an approved pilot window. |
| `review` | Choose a module. The review covers only the listed functions and nearby code. A live review needs an active window. |

```sh
gh workflow run triage.yml --ref main -f mode=synthetic
gh workflow run triage.yml --ref main -f mode=replay -f run_id="$SOURCE_RUN"
gh workflow run triage.yml --ref main -f mode=review -f module=mcp-search
```

The available scopes are `pdf-signatures`, `worksheet-pdf`, `svg-text`, `json`, `json-schema`, `mcp-search` and `review` for review decisions. They are defined in [collect.py](../.github/triage/collect.py). There is no free-form prompt, path or model input.

## Activate only with verified free credits

The [subscription credit rules](https://developers.openai.com/api/docs/guides/chatgpt-api-credits) cover the [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create/). They exclude Codex usage through API keys. For this reason the workflow calls Responses directly instead of installing [Codex Action](https://github.com/openai/codex-action). GitHub stores the key. OpenAI bills the organization associated with it.

**Paid credits can be consumed automatically after a grant runs out.** There is no per-request grant-only flag. A project budget alert cannot enforce free-only use. Keep generation off whenever the conditions below are uncertain.

1. Check the organization and project of the repository secret `OPENAI_API_KEY` in the [billing dashboard](https://platform.openai.com/settings/organization/billing/overview). Verify an active eligible grant, no purchased balance, no auto recharge and no postpaid billing. Use a dedicated restricted project key. Never paste the key in a workflow input, chat or issue.
2. Check the offline example first. In **Settings → Secrets and variables → Actions → Variables**, set the repository variable `FELLOWERA_AI_GRANT` to `pilot:YYYY-MM-DD`. Use an exclusive UTC midnight within the next seven days and no later than grant expiry.
3. Run `pilot` once. Open the actual report. Confirm that it identifies the missing last row, includes a safe correction and tests a single row and reversed bounds. Check token usage and whether the report lets you locate the fault without reading the log. Reject a poor answer. A `pilot-candidate` still needs human review.
4. Only after that review, change the variable to `active:YYYY-MM-DD:PILOT_RUN_ID` with the numeric ID of that successful run. Both the window and the pilot must be current. There is no automatic renewal. To stop, remove the variable and cancel queued or running analysis jobs before changing keys or billing. Jobs see the variables available when queued.

## Safeguards and limits

- Only the metadata or reserved request step has access to the OpenAI secret. The collector reads bounded log tails and annotations on a separate runner. It extracts fixed signal names and checks each location against a public source allowlist. It drops raw messages, literals, comments and sensitive paths or lines. The model receives up to three short, filtered source excerpts. No user files, caches, previous executable artifacts or upstream code are loaded into the secret-bearing job.
- [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) receives at most 10,000 serialized request bytes and 1,400 output tokens, including reasoning. No tools, redirects or retries. The client disables response storage, requests explicit caching with no breakpoints and validates structured output. Storage settings do not waive the provider's abuse monitoring rules.
- At most one request per source run. A reservation covers the commit, failure class and primary location, or the commit and module. The shared limit is two reservations per rolling 24 hours and eight per rolling 30 days, including pilots and timeouts. Reservations are recorded before generation. Missing accounting data blocks generation. A newer main revision makes earlier failures offline only.
- The ledger relies on 35-day GitHub artifacts. Preserve them and allow at least 35 days of retention. Manual deletion, delayed artifact visibility and billing changes can defeat local accounting. These limits do not guarantee a dollar cap. When runs arrive together, GitHub can replace a pending live job. Check the preliminary offline report and the ledger first.
- Run `python3 -I -m unittest discover -s .github/triage` to check the workflow logic without a key. The Independent checks workflow also runs these offline tests.
