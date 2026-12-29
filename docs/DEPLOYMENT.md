# Deploy transactional email

The Node.js 24 account service sends email codes for sign-up, sign-in, email linking and password resets. Project invitations use the same SMTP connection settings and quota. The public site never receives the SMTP credentials.

## Configure the account service

1. Use the server settings in [the example environment](../.env.example) alongside your existing account configuration. Keep the existing Turnstile keys, account database and private, writable invitation receipt directory. Unset test recipients in production. The service reads its environment on startup.
2. For FellowEra, use Alibaba Cloud DirectMail in US East (Virginia). The adapter verifies the endpoint, sender and reply address shown in the example. Port 465 uses implicit TLS with certificate and hostname verification. The sender and reply address must already be verified. A different operator must configure their own verified sender and update the adapter's identity checks.
3. Supply the SMTP credential through exactly one of `SMTP_PASSWORD_FILE` (an absolute path) or `SMTP_PASSWORD` (a secret injected at runtime). Keep secrets outside the checkout, web assets, service arguments and logs. For systemd, store the single-line password in a root-only file and use a drop-in such as the following.

   ```ini
   [Service]
   LoadCredential=fellowera-smtp:/etc/fellowera/directmail.secret
   Environment=SMTP_PASSWORD_FILE=%d/fellowera-smtp
   ```

4. Enable `FELLOWERA_LATEX_AUTH_TRUST_CLOUDFLARE_IP=1` only on an isolated loopback listener behind a trusted Cloudflare tunnel that supplies the real visitor IP. Otherwise the service counts by socket address, which can group visitors behind a proxy. Never trust a client-supplied forwarding header.
5. Restart the account service and verify the `production-mail` startup event. Check the sender, reply address, localized message and resend timer with a controlled mailbox. Test a new account and a project invitation. SMTP acceptance does not guarantee inbox placement.

## Control volume and recover safely

All six limits take positive integers. The defaults allow one request per recipient every 60 seconds, five per recipient and twenty per network over a rolling hour, 10,000 per UTC day and 50,000 per UTC calendar month. Each account may send at most 50 invitations in a rolling 24-hour period across projects and devices (`MAIL_INVITER_DAILY_LIMIT`). Reaching that limit does not prevent account verification. These are caps on this installation, independent of provider billing quotas. Include other services using the same account when planning a budget.

Keep the private `<account database>.mail-quota.sqlite` file on persistent local storage with its SQLite journal files. All sending processes must share this file on one host. Use SQLite-aware backups. Preserve the quota database across redeploys and restores. It records keyed recipient, network and invitation sender digests, reservation times and aggregate counters. A write transaction reserves a slot before delivery. Failed or uncertain submissions retain the reservation. A rejected request returns HTTP 429 with a reason and a retry delay. Do not reset counters by deleting the file.

A submission has a 5.5-second deadline per attempt. Only a definite transient failure permits a second attempt after 300 ms. A lost acknowledgement after sending the body returns an uncertain result. Never replay such a request automatically. The invitation ledger protects against repeat submissions. Look for `mail-submission` events with the attempt and outcome. The service never falls back to another sender on an SMTP error.

For credential rotation, replace the secret, restart and verify the provider. For manual rollback, first check pending submissions. Remove the DirectMail SMTP settings together and restart only after verifying the original loopback Postfix service. Keep the receipt directory and quotas. Neither a provider switch nor rollback requires changing inbound mail routing.

## Check account and collaboration admission

Verify the `authentication-address-mode` event when the listener starts. The default `socket` mode ignores forwarding headers. In `cloudflare-with-socket-fallback` mode the service checks the visitor header only from a loopback peer. A missing or malformed value falls back to the peer. Configure the tunnel to replace that header and prevent other processes from reaching the listener. IPv4 and IPv4-mapped addresses share a key. IPv6 addresses share a key within each /64. These keys apply to rate limits only.

If Google sign-in runs through the separate auth gate, verify the same tunnel restrictions there before enabling `FELLOWERA_LATEX_AUTH_TRUST_CLOUDFLARE_IP=1` on **both** services. The gate counts by network but forwards the verified visitor address intact. Without that setting, the account service sees the gate as one visitor. Share redemption has a separate opt-in, `FELLOWERA_LATEX_SHARE_TRUST_CLOUDFLARE_IP=1`, on the account service. Enable it only for an equally protected route. Both flags default to off.

- The account listener and sign-in gate each accept up to 1,024 concurrent connections. The account listener keeps idle HTTP connections for five seconds. Keep the listener private and configure edge connection limits separately.
- By default each network gets 20 Google and 20 OAuth starts per minute. The service allows 60 Google starts and 60 OAuth starts per resource per minute. Anonymous OAuth starts can take at most 45 slots per resource. A password attempt is counted against both the source network and the combination of mailbox and network.
- Turnstile permits 30 verification attempts per network and 360 outbound checks per minute across the service. Only accepted proofs count against the 120 verified proofs per minute and enter the replay ledger.
- Client metadata and signing keys share a cache. New lookups allow 18 requests per network and 30 per destination host per minute, up to 90 in total. At most two lookups per network or host run concurrently, with four in total. Failed lookups have a five-second backoff.
- New passwords can include spaces and Unicode, with 12 to 128 code points and no control or bidirectional formatting characters. Enrollment checks common passwords and repeated patterns locally. Existing sign-ins use the original credential exactly.

The standalone development relay requires `STRATA_LATEX_ORIGIN` to list exact browser origins separated by commas, for example `http://127.0.0.1:5173`. The relay allows messages up to 8 MiB. Origin checks do not authenticate users. Keep the development relay private and use the account service for hosted collaboration.

### Shared project capacity

The Node account service uses the same SQLite usage totals across restarts. Watch stderr for `LATEX_SHARED_CAPACITY` warnings at 70% and 90% of the configured project count or built-in invitation, active task and proposal budgets. These notices include aggregate counts only. At 70%, check available disk, backup headroom and retention before adjusting any ceilings. Above 90%, new allocations favor first projects and smaller consumers. Existing projects, accepted memberships, cancellations and exact operation retries remain available. Never raise a hard limit solely to suppress a warning.

The upload lane charges received bytes, including chunked requests. Keep the global budget at least twice the largest expected single upload. A single account can hold at most half the budget. An upload gets 12 seconds to start plus one second per 32 KiB received, subject to the existing idle and total time limits. Keep the proxy's body and idle limits compatible.

Guest link password checks use a bounded asynchronous queue. Trust Cloudflare addresses only when direct origin traffic is blocked and the forwarding headers are authenticated. Without that setting, the service uses the socket peer. Source networks with repeated failures incur a delay, including behind a shared proxy, but a correct password can still work. The application records keyed network identifiers, never the raw credentials.

Requesting closure revokes outstanding invitations to the account's verified mailboxes. During the withdrawal period the service refuses new invitations to those addresses. Withdrawing a closure does not restore earlier invitations. Owners can issue new links after withdrawal.
