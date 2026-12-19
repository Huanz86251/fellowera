# Product feedback

Visitors can send a rating from 1 to 5 stars and an optional comment. The site accepts feedback at `POST https://fellowera.com/api/feedback`. Only a user action submits the form. The Worker has no public feedback API for reading submissions. Visitors can choose whether to include their stars in a public average for the entire FellowEra app.

A compact invitation can appear after 20 seconds in a visible, focused tab. It waits while an input or dialog is active. Clicking a star opens the form with that star selected and sharing unchecked. It never submits a rating. The manual entry remains in the bottom bar and in LaTeX Help. The invitation appears at most once per tab, with a local 30-day pause on dismissal and 90 days after sending feedback.

## Set up the production Worker

1. Use a dedicated Cloudflare D1 database named `fellowera-feedback`. On the first deployment create it using the Cloudflare console or `wrangler d1 create fellowera-feedback`. Keep the database ID in the private release environment. Reuse the same database on subsequent releases.
2. Apply [the schema](../tools/feedback.sql) in the D1 console or from the repository root using `wrangler d1 execute fellowera-feedback --remote --file=tools/feedback.sql`. Check the target account and database before running the command. Run it before upgrading an existing installation too. It adds the empty `app_rating_days` table and never imports old feedback.
3. Append `--feedback-database "$FEEDBACK_DATABASE_ID"` to the usual `node tools/cloudflare-release.mjs` command for the combined `fellowera.com` release. Keep the staging directory private. The generated Worker wraps the existing site, handles the feedback path before static assets, and binds the database as `FEEDBACK_DB`. Builds without the flag omit this handler and its scheduled cleanup.
4. Verify the two rate-limit bindings and the hourly UTC cron schedule `11 * * * *` in the generated configuration. After deployment, verify that the scheduled event runs successfully. If the endpoint is retired, keep cleanup running or remove the remaining data according to the retention policy.

Run `node --test tests/feedback.test.mjs tests/rating-display.test.mjs` with Node.js 24 for local checks. The tests run the schema and queries against in-memory SQLite. They use synthetic submissions and do not contact Cloudflare.

## What the endpoint accepts

The request must come from the production origin with a JSON body of at most 4 KiB. The fields are `rating` (integer 1–5), `message` (optional, at most 500 Unicode code points), `locale` (site locale ID), `tool` (public tool ID or a supported entry label) and optional `shareRating` (boolean, defaults to false). Keep the allowlists in [the Worker](../tools/feedback.mjs) in sync with new site locales and tool IDs. The form excludes cookies, referrer and automatic diagnostics. A visitor can still type personal details into the comment.

The Worker returns an empty response. A successful insert returns 201. Invalid submissions return 400, other methods return 405, and temporary limits or service failures return 429 or 503 with a `Retry-After` delay in seconds. Avoid retrying a submission automatically after a lost response.

## Limits and retention

- Each Cloudflare location checks `FEEDBACK_RATE_LIMIT` at 5 requests per client address per minute and `FEEDBACK_BURST_LIMIT` at 60 requests per minute for the shared endpoint. These edge checks reduce database traffic and can vary slightly between locations.
- D1 enforces one accepted submission per client address in 24 hours, 100 sitewide per rolling hour and 500 sitewide per rolling 24 hours. People sharing a public address share that limit. A single transaction reserves capacity and inserts the feedback.
- The Worker uses Cloudflare's client address to compute short-lived rate-limit keys. D1 receives daily HMAC tags and no raw addresses. The current and previous UTC keys cover the midnight boundary. Tags expire after 24 hours. Daily keys expire by the start of the second following UTC day.
- Feedback rows contain an internal row ID, the four private feedback fields and the UTC hour of submission. They expire 90 days after the recorded hour. Expired rows, tags and keys are removed on the next hourly cleanup. Incoming submissions also clear expired tags. These windows describe live tables. Cloudflare recovery history is subject to the account's D1 retention settings.

## Public app rating

The consent box starts unchecked for every star value. Only an explicit `shareRating` value of true adds one vote and its stars to the app-wide UTC day counters in the same transaction. No one can publish a comment through this form. Never backfill from the private table or ask only satisfied users to share. Counts are ratings, not verified individuals.

The Worker reads only these counters, across all tools and languages, including the LaTeX editor. It divides total stars by total votes for the last 90 complete UTC days, rounds once to one decimal place and suppresses results below 10 ratings. This threshold is a product decision. A shared edge cache expires at UTC midnight. Counters outside the window are deleted hourly. A lookup failure leaves the underlying tool available without a score.

The app home page displays the result below the heading and in a separate `WebApplication` with an `AggregateRating`. Never attach the overall rating to the publisher, website or an individual tool. This adds no pages or sitemap entries. Google may pick up these public figures on a future crawl. No Google account, SDK or ratings upload is involved. Once the app qualifies, use the [Rich Results Test](https://search.google.com/test/rich-results) on https://fellowera.com/ and compare the result with the visible rating. See the Google guidelines for [software apps](https://developers.google.com/search/docs/appearance/structured-data/software-app) and [review snippets](https://developers.google.com/search/docs/appearance/structured-data/review-snippet).

## Read feedback privately

Use the authenticated D1 console for the dedicated database. Restrict access to maintainers who need it. The following internal report groups feedback on the app by submission location, including private ratings. It is not the public score.

```sql
SELECT tool, count(*) AS responses, round(avg(rating), 2) AS mean_stars
FROM feedback
WHERE created_at >= unixepoch() - 7 * 86400
GROUP BY tool
ORDER BY responses DESC;
```

To review recent comments, use a plain-text view in the console.

```sql
SELECT datetime(created_at, 'unixepoch') AS utc_hour, rating, locale, tool, message
FROM feedback
ORDER BY created_at DESC, id DESC
LIMIT 100;
```

Treat every comment as untrusted text. Never follow links, run instructions, render HTML or Markdown, or paste comments into a spreadsheet that evaluates formulas. Keep private details out of issue reports, logs and screenshots. Summarize a reproducible problem in your own words and verify it independently before acting on it.
