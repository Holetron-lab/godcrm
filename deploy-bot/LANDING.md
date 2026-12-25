# Homepage release for godcrm.ai

The owner sends `/deploy_landing <40 lowercase hex digits>` in a private Telegram
chat. The SHA must be the integrated tip of local `main`. This authorizes one G9
if needed and one promotion of the approved homepage. The command shares the
production mutex and message deduplication in the single polling bot. It does
not call CRM deploy, migrations, runtime sync, PM2 or nginx reload. A normal CRM
deployment leaves this homepage pinned. Release any further homepage changes
through this command.

## One-time installation by the authorized administrator

1. Reserve the operation. Back up the current bot, nginx configuration, homepage
   routing and any previous static release under `/root/backups/temp/`. Verify
   the copy and record the old configuration and its restore procedure.
2. Install the reviewed bot and its sibling modules from the integrated SHA.
   Keep the existing private environment. Require one polling worker on .128,
   explicit positive `OWNER_ID`, local `PROD_HOST`, correct `PROD_CODE`, and the
   existing G9 runner prerequisites. Keep `LANDING_ENABLED` unset for now.
3. Create real directories `/srv/godcrm/landing` and its child `_landing`
   (0755). Create `/var/lib/godcrm/landing` and its children `incoming`,
   `approvals`, `receipts` (0700). Only the trusted administrator/bot account
   may write these trees. Keep all ancestors protected from other writers.
4. Review the [nginx include](../deploy/nginx/landing.inc) against the actual
   **godcrm.ai HTTPS virtual host only**. Split any shared host block first.
   Preserve TLS, security headers, compression, MIME types and access policy.
   Require the existing CRM upstream on `/welcome`, no conflicting exact root
   location, and no caching or HTML rewriting at the edge for `/`. Validate
   the proposed config with `nginx -t` and apply through the authorized channel.
   Before first publication, the internal fallback must still serve the CRM
   landing at `/?lang=ru` without changing the address. Check `/blog`, `/s/help`,
   `/api`, auth and app.godcrm.ai separately. Only the exact apex root changes.
   Existing SPA navigation, www and `/welcome` retain the CRM version.
5. After administrator acceptance enable `LANDING_ENABLED=1` in the dedicated
   bot environment and activate the updated bot through its authorized channel.
   Check denial for a non-owner and usage for a missing SHA before a real run.

## Preparing each release

Use a fresh isolated clean checkout of committed main with the pinned lockfile
and toolchain. Do not copy environment files, node_modules or existing dist.
Run the normal required project checks including `npm run build`, typecheck,
ESLint and `npm run lint:i18n`. From the repository root run

```sh
node --test deploy-bot/landing.checks.mjs
node_modules/.bin/tsc -p scripts/landing/tsconfig.json
node scripts/landing/build.mjs
sha=$(git rev-parse HEAD)
node scripts/landing/smoke.mjs "scripts/landing/dist/$sha" "$sha"
```

Record the final JSON from the build. Its digest covers SHA, relative names
and contents of the pre-rendered HTML, JS, CSS and other emitted assets.
The offline Chromium smoke must print the same digest. It intercepts the API.
Keep favicon, media, docs and blog available through the existing upstream.

Complete the authorized staging workflow at dev.godcrm.ai with gate 1 and
real API/browser smoke for that SHA. Test the standalone files on an isolated
preview using the same routing and staging API. For localized releases check
en/ru/fr/de/zh-CN, query string, keyboard, refresh, history, mobile header,
FAQ, docs, source, MCP, news and theme. Retain the staging logs. A fixture
or a check of the CRM bundle alone cannot certify this package.

After a verified backup, the authorized administrator places the **exact tested
files** under `/var/lib/godcrm/landing/incoming/<sha>/{index.html,assets/}`.
Use a new directory. Keep it private and unchanged. Verify the digest there.
The trusted administrator attests to the recorded results by installing
`approvals/<sha>.json` last, regular file, bot UID, mode 0600. Replace every
placeholder with verified values. Use an expiry covering the G9 window.
The file is a local trust boundary. It is never accepted from Telegram.

```json
{
  "origin": "https://godcrm.ai/",
  "sha": "<integrated SHA>",
  "digest": "<build and staging digest>",
  "expiresAt": "<ISO 8601 UTC expiry>",
  "build": "PASS",
  "i18n": "PASS",
  "gate1": "PASS",
  "browser": "PASS",
  "api": "PASS"
}
```

## Verification and recovery

The bot reuses validated same-SHA production G9 evidence if available.
Otherwise it uses a clean detached snapshot and the repository's serial
`scripts/dev-test.sh` runner on dev72 with the isolated test database.
Landing receipts are separate and cannot authorize `/deploy_prod`. Never
copy them to the production receipt directory. A failed or ambiguous run
requires reconciliation. No automatic retry.

Before switching, the bot saves the previous target and verifies its copy
under `/root/backups/temp/landing-<sha>-*`. The first run records a null
target for the upstream fallback. It rechecks main and approval, installs
versioned files, then atomically replaces the relative `current` link.
It verifies the public root and every asset by HTTPS status, MIME for HTML,
JS and CSS, and content hash. Preserve older assets for open tabs.

On smoke failure the bot restores the link and verifies the previous static
release when present. For first-run rollback check the upstream fallback
manually. On crash, timeout or unknown state stop further commands, inspect
`receipts/<sha>.json`, the current link, G9 report, backup and served bytes.
The authorized administrator can restore the recorded previous relative link
via a temporary link and atomic rename, or remove only the first-run current
link after checking its target. Verify root, languages, assets and unaffected
CRM routes. Reconcile evidence before another release. Disabling the bot
flag prevents future commands and leaves the installed version in place.
