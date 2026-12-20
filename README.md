# Cloudflare Email Fallback Worker

Normal Cloudflare Email Routing forwarding first. If that attempt throws, send a new message from a configurable address to the **same** destination, with the original subject, full readable body where it fits, the original sender at the end, and the intact original attached as `original.eml`. Small attachments are also copied as separate downloads when they fit. No R2, KV, or database. The Worker keeps the original only in memory for the request and does not log addresses or email content.

正常转发成功不补发。转发失败时，用可配置的发件地址给同一个目标发送一封新邮件，保留原主题并直接展示原正文和 HTML 排版，末尾标明原发件人，并附原始 `.eml`。体积允许时也单独附上原附件。不存盘，不使用 R2；收件人应按普通邮件附件处理原件。

## Setup

1. Enable [Email Routing](https://developers.cloudflare.com/email-service/get-started/route-emails/) and verify the existing destination mailbox. Enable [Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/) for the domain used in `FALLBACK_FROM`. Verified destinations can receive from the Free plan; account limits still apply. Set up the sender domain's authentication records as Cloudflare directs.
2. Set these Worker variables privately (Dashboard → Worker → Settings → Variables and Secrets, or via Wrangler secrets). Do not commit real addresses or API tokens.

   | Variable | Example | Purpose |
   | --- | --- | --- |
   | `FALLBACK_FROM` | `error@example.com` | Sender of the newly composed fallback message |
   | `ROUTING_MAP` | `{"inbox@example.com":"verified@example.net"}` | Original envelope recipient → its existing Cloudflare forwarding destination (optional if a default is configured; use Text or Secret) |
   | `DEFAULT_TARGET` | `verified@example.net` | Optional verified destination for recipients without an exact mapping |

   Exact mappings win. With only `DEFAULT_TARGET`, you can omit `ROUTING_MAP`. To cover all remaining addresses on a domain, also point Cloudflare’s catch-all rule to this Worker; setting the variable alone does not change any Routing rule. Use a verified mailbox that does not route back to this Worker.

3. Install the pinned dependencies (`npm ci`), then deploy using Wrangler (`npx wrangler deploy`). If using CLI secrets, upload the Worker before setting its secrets and **do not connect a route yet**. Consider restricting the [send binding](https://developers.cloudflare.com/email-service/configuration/send-bindings/) to the private sender and destinations in your deployment. The public example is generic.
4. Point a disposable alias to **Send to a Worker** and test normal delivery and fallback against a controlled test mailbox/rejection. Only then switch the intended existing rule to this Worker. No change to MX or other rules is needed. To roll back, restore the original **Send to an email** action and destination.

## Reuse destinations from existing Routing rules

A Worker receives the original SMTP envelope recipient in `message.to`; an action pointing to a Worker no longer carries the old forwarding destination. **Export before switching the rule.** Use a least-privilege read-only token and the [list routing rules API](https://developers.cloudflare.com/api/email-routing/rules/methods/list-account/) (zone-scoped URL below). Repeat for each page, if needed. The script never modifies a route.

```sh
umask 077
curl --fail-with-body --silent --show-error \
  -H "Authorization: Bearer ${CF_ROUTING_READ_TOKEN}" \
  "https://api.cloudflare.com/client/v4/zones/${CF_ZONE_ID}/email/routing/rules?enabled=true&per_page=50&page=1" \
  > rules-page-1.json
node scripts/import-routing.mjs rules-page-1.json > routes.json
```

Import only the aliases you are switching; inspect the generated map privately. Copy its JSON into `ROUTING_MAP` (or `npx wrangler secret put ROUTING_MAP < routes.json`). The importer only maps enabled exact-match forward rules; it does not import catch-all rules or guess destinations, and refuses duplicate aliases. Matching is case-insensitive and strips plus tags to mirror Cloudflare Routing. No Routing API token is needed by the deployed Worker.

## Behavior and testing

- If both attempts fail, the Worker throws so Routing can return a temporary SMTP failure. The sending server decides whether it retries. A retry or ambiguous destination timeout can cause duplicates.
- A successful fallback means Email Sending **accepted** it, not that the recipient inbox received it. Check Email Sending Activity Log. Bounces after acceptance do not trigger another fallback. Do not configure the target to route back into this Worker.
- Originals above 17 MiB still get a normal forward attempt but are too large for this fallback's conservative attachment budget (Cloudflare caps the new message, including MIME overhead, at 25 MiB). Nothing is silently sent without the original attached. Only up to ten original attachments are duplicated as separate files, within the same attachment budget; all original attachments remain in `original.eml`. The fallback passes through the original HTML rather than sanitizing it. It preserves the template, styles, links and remote image references, adding the sender footer before the closing body tag when present. The receiving mail client controls what it will display or load. Use trusted verified destinations and handle links and attachments as you would with normal email. If the body cannot be parsed or fit alongside the intact original under the size limit, open `original.eml` for the complete message. The sender footer reports the received headers, not a verification claim.
- `npm ci && npm test` (Node.js 22+) runs local mocked tests without credentials. It does not prove live delivery, client attachment rendering, or that a particular provider will accept the message. Verify both paths on a disposable alias before using it for important mail.

MIT licensed.
