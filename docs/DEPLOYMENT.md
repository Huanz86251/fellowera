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

All five limits are positive integers. The defaults allow one request per recipient every 60 seconds, five per recipient and twenty per IP over a rolling hour, 10,000 per UTC day and 50,000 per UTC calendar month. These are caps on this installation, independent of provider billing quotas. Include other services using the same account when planning a budget.

Keep the private `<account database>.mail-quota.sqlite` file on persistent local storage with its SQLite journal files. All sending processes must share this file on one host. Use SQLite-aware backups. Preserve the quota database across redeploys and restores. It records keyed recipient and IP digests, reservation times and aggregate counters. A write transaction reserves a slot before delivery. Failed or uncertain submissions retain the reservation. A rejected request returns HTTP 429 with a reason and a retry delay. Do not reset counters by deleting the file.

A submission has a 5.5-second deadline per attempt. Only a definite transient failure permits a second attempt after 300 ms. A lost acknowledgement after sending the body returns an uncertain result. Never replay such a request automatically. The invitation ledger protects against repeat submissions. Look for `mail-submission` events with the attempt and outcome. The service never falls back to another sender on an SMTP error.

For credential rotation, replace the secret, restart and verify the provider. For manual rollback, first check pending submissions. Remove the DirectMail SMTP settings together and restart only after verifying the original loopback Postfix service. Keep the receipt directory and quotas. Neither a provider switch nor rollback requires changing inbound mail routing.
