# Product feedback

Visitors can send a rating from 1 to 5 stars and an optional comment. The site accepts feedback at `POST https://fellowera.com/api/feedback`. Only a user action submits the form. The Worker has no public feedback API for reading submissions. Submitted ratings count toward the overall average. Comments stay private. No sign-in is required.

The invitation needs both a successful task and at least 20 seconds in a visible, focused tab. A user-initiated compile, conversion, save or browser download handoff qualifies. Browsers do not confirm the final disk write for ordinary downloads. The invitation defers to active inputs and dialogs. Selecting a star starts a five-second correction window. Choose another star to restart the window, or use Undo to cancel. Only then does the browser send the chosen rating automatically. A successful response briefly shows a thank-you. Failed submissions never retry automatically.

The browser remembers only a completion flag and timer for this tab. Showing the prompt pauses new invitations for 30 days across tabs regardless of how the prompt closes. A successful submission extends this to 90 days. On narrow screens the manual feedback button follows the page content.

Give feedback remains available in the bottom bar and in LaTeX Help. In the manual form, select a rating, optionally write a comment, then press Send feedback. After a quick rating, use this same control in the same tab within 24 hours to add one private comment without voting again.

## Set up the production Worker

1. Use a dedicated Cloudflare D1 database named `fellowera-feedback`. On the first deployment create it using the Cloudflare console or `wrangler d1 create fellowera-feedback`. Keep the database ID in the private release environment. Reuse the same database on subsequent releases.
2. Apply [the schema](../tools/feedback.sql) in the D1 console or from the repository root using `wrangler d1 execute fellowera-feedback --remote --file=tools/feedback.sql`. Check the target account and database before running the command. Run it before upgrading an existing installation too. It adds `app_rating_days` and `feedback_followups` without importing old feedback.
3. Append `--feedback-database "$FEEDBACK_DATABASE_ID"` to the usual `node tools/cloudflare-release.mjs` command for the combined `fellowera.com` release. Keep the staging directory private. The generated Worker wraps the existing site, handles the feedback path before static assets, and binds the database as `FEEDBACK_DB`. Builds without the flag omit this handler and its scheduled cleanup.
4. Configure the Worker secret `FEEDBACK_TURNSTILE` as a JSON string with the fields `sitekey` and `secret` for a managed Turnstile widget on `fellowera.com`. Use the Cloudflare secret manager or `wrangler secret put FEEDBACK_TURNSTILE`. Keep values out of the repository, build output and deployment logs. A missing secret disables rating submission.
5. Verify the two rate-limit bindings and the hourly UTC cron schedule `11 * * * *` in the generated configuration. After deployment, verify that the scheduled event runs successfully. If the endpoint is retired, keep cleanup running or remove the remaining data according to the retention policy.

Run `node --test tests/feedback.test.mjs tests/rating-display.test.mjs` with Node.js 24 for local checks. The tests run the schema and queries against in-memory SQLite. They use synthetic submissions and do not contact Cloudflare. The [offline Workerd checks](DEVELOPMENT.md#finding-bugs-beyond-the-regression-suite) also run the handler against a temporary D1 database. Two simultaneous ratings from one network must produce one vote. Only one comment may use its receipt. A failed aggregate update must leave the same network free to retry.

## What the endpoint accepts

When someone submits a new rating, the Worker first returns 428 with a public `X-Feedback-Site-Key`. No vote is stored. After verification the browser submits the same rating once with `X-Feedback-Verification`. The Worker verifies the response using Siteverify, checks the hostname and the `feedback` action, and discards the token. One-use comment receipts already represent verified votes. Feedback and file contents are never sent to the widget provider for verification.

The request must come from the production origin with a JSON body of at most 4 KiB. The fields are `rating` (integer 1–5), `message` (optional, at most 500 Unicode code points), `locale` (site locale ID), `tool` (public tool ID or a supported entry label) and optional `shareRating` (boolean, defaults to false). Keep the allowlists in [the Worker](../tools/feedback.mjs) in sync with new site locales and tool IDs. The form excludes cookies, referrer and automatic diagnostics. A visitor can still type personal details into the comment.

A quick vote also sets `quick: true` and `shareRating: true` with an empty message. On success the Worker returns an opaque, single-use `X-Feedback-Receipt` header. The tab stores the receipt in session storage, falling back to memory if unavailable. A follow-up POST carries only `receipt` and a nonblank `message`. It can fill the existing empty comment once within 24 hours. It cannot read, replace or add ratings. Never log receipts or put them in URLs.

The Worker returns an empty response body. A successful insert returns 201. Invalid submissions return 400, other methods return 405, and temporary limits or service failures return 429 or 503 with a `Retry-After` delay in seconds. Avoid retrying a submission automatically after a lost response.

## Limits and retention

- Each Cloudflare location checks `FEEDBACK_RATE_LIMIT` at 5 requests per IPv4 address or IPv6 /64 per minute and `FEEDBACK_BURST_LIMIT` at 60 requests per minute for the shared endpoint. These edge checks reduce database traffic and can vary slightly between locations.
- D1 enforces one accepted rating per IPv4 address or IPv6 /64 in 24 hours, 100 sitewide per rolling hour and 500 sitewide per rolling 24 hours. Star-only submissions are capped at 80 per hour and 400 per day to leave room for comments. The same network shares an allowance. HTTP 429 distinguishes network, capacity and short edge limits using X-Feedback-Limit. Tool start events have a separate five-per-minute key in the same edge limiter. A single transaction reserves capacity and inserts the feedback. Follow-ups remain subject to edge limits and require a valid unused receipt. D1 stores its digest, the feedback row ID and the expiry. A successful comment consumes the receipt. Hourly cleanup deletes expired receipts.
- The Worker uses Cloudflare's client address to compute short-lived rate-limit keys. D1 receives daily HMAC tags and no raw addresses. The current and previous UTC keys cover the midnight boundary. Tags expire after 24 hours. Daily keys expire by the start of the second following UTC day.
- Feedback rows contain an internal row ID, the four private feedback fields and the UTC hour of submission. They expire 90 days after the recorded hour. Expired rows, tags and keys are removed on the next hourly cleanup. Incoming submissions also clear expired tags. These windows describe live tables. Cloudflare recovery history is subject to the account's D1 retention settings.

## Public app rating

The current form sends `shareRating: true` for every star value on explicit submission. Each accepted submission adds one vote and its stars to the app-wide UTC day counters in the same transaction. The API still treats a missing or false flag as private to honor earlier forms and cached clients. Never backfill from the private table or ask only satisfied users to rate the app. Only the average and number of ratings are public. Counts represent submissions and may include returning visitors.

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
