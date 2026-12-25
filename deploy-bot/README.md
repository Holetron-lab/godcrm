# GodCRM Deploy Bot

Telegram bot to deploy / restart / inspect the GodCRM app from chat.
Publish only the marketing homepage with [`/deploy_landing <full SHA>`](LANDING.md). Disabled until explicitly installed and enabled.


## Config (`deploy-bot/.env`)

The bot is **env-driven** so it survives server migrations without code edits.
A host value of `local` (or empty) means "run on the box the bot itself runs on"
(single-box mode). Any other value is treated as an ssh target (e.g. `root@1.2.3.4`)
and commands are executed over ssh.

| Var | Default | Meaning |
|-----|---------|---------|
| `BOT_TOKEN` | — (required) | Token from @BotFather |
| `OWNER_ID` | `423753027` | Telegram user id allowed to run commands (`0` = no whitelist) |
| `PROD_HOST` | `local` | PROD server. `local` if the bot runs on it, else `root@IP` |
| `DEV_HOST` | `local` | DEV diagnostics/logs host; does not select the `/deploy_dev` destination |
| `PROD_PM2` | `godcrm` | PM2 process name on PROD |
| `DEV_PM2` | `godcrm` | DEV diagnostics process; deployment uses `scripts/deploy.sh` |
| `PROD_CODE` | `/root/production/business-crm` | Code path (same on both hosts) |
| `DEV_RSYNC_TARGET` | — | Legacy setting, ignored by `/deploy_dev` |

### Staging deployment

`/deploy_dev` runs exactly `make -C /root/production/business-crm dev` on
`PROD_HOST` (the source host), with a 15-minute command timeout. `PROD_CODE`
must match that canonical path; a different path is rejected before execution.
The destination comes from the source checkout's git-ignored
`scripts/deploy.local.env`, as for an administrator's `make dev`.
There is no single-box fallback, separate bot rsync/build, or extra PM2 restart.

```env
BOT_TOKEN=<token from @BotFather>
OWNER_ID=423753027
PROD_HOST=local
PROD_CODE=/root/production/business-crm
DEV_HOST=dev72
```

Before invoking, the executor must verify the committed source SHA and working
files, destination/configuration, actual `godcrm_test` database, verified backup,
refresh completion and absence of competing deployment/integration. These
preconditions remain part of the deployment runbook, not checks added by this
handler. Nonzero make/SSH status produces failure, with no fallback or automatic
retry. On timeout, inspect any remote activity before retrying. Success means
`make dev` exited zero; full gate 1 and real API smoke remain separate checks.

### Connector read-only profile

`/connector_ro_status`, `/connector_ro_start` and `/connector_ro_stop` run only
`bash /root/production/business-crm/scripts/dev-connector-ro.sh <action>` on
`DEV_HOST`. They do not use `PROD_HOST`, accept no free-form arguments and share
one operation lock. Start/stop timeout is 3 minutes; status timeout is 1 minute.

These commands do not switch public DEV to production. Public `godcrm:5000`
remains on `godcrm_test`; the optional profile is loopback-only on `:5002` and
requires the separately provisioned `godcrm_dev_ro` role and root-only profile
configuration. See `scripts/DEV-OPERATIONS.md` §Database profiles and smoke
isolation. A successful bot response includes the manager's own health and
identity checks; a nonzero remote command is reported as failure without retry.

## Run

```bash
cd /root/production/business-crm/deploy-bot
npm install
# create .env (see above) with your token, then:
pm2 start ecosystem.config.cjs
pm2 save
pm2 logs deploy-bot --lines 20     # startup prints the resolved PROD/DEV targets
```

## Commands

`/status` · `/restart_prod` · `/pull_prod` · `/deploy_dev` · `/release_prod` ·
`/deploy_prod` · `/connector_ro_status` · `/connector_ro_start` · `/connector_ro_stop` ·
`/logs` · `/logs_dev` · `/claude_kill` · `/claude_restart` · `/whoami` · `/start`

### Owner-authorized Ring 0 release

`/release_prod <full-SHA>` is the normal production command. The owner's command
authorizes one serial G9 run on a clean worktree of that commit and, only after a
validated PASS, deployment of the same SHA to Ring 0. G9 uses the existing
`scripts/dev-test.sh` runner on dev72 and its isolated `godcrm_test:5434` database.
The default G9 timeout is one hour (`G9_TIMEOUT_MS` overrides it); the clean G9
worktree defaults to `/root/wt-release-g9` (`G9_WORKTREE`).

Receipts are stored as one JSON file per SHA in `PROD_RELEASE_ROOT` (default
`/var/lib/godcrm/production-releases`). `/deploy_prod` refuses a missing, invalid,
non-passing or different-SHA receipt. G9, deploy, restart, pull and DB swap share
one production mutex. A repeated completed command only checks `.promoted-sha` and
reports status. Persisted running, passed, deploying, failed or unknown states are
never resumed automatically; reconcile the G9 evidence and `.promoted-sha` first.
A completed deploy requires sealed deploy evidence, the exact promoted SHA and a
post-restart `GET /api/health` health/smoke check.

## Local MCP configuration

`/deploy_prod` (Ring 0) and `/deploy_dev` exclude the root `.mcp.json` from
rsync. Each destination owns this configuration: deployment neither overwrites
an existing file nor installs the artifact's copy when the destination has none.
The DEV exclusion also protects the file from `--delete`. Provision a missing
configuration separately with the destination's credentials.

Verify without Telegram, SSH, database access, or process restarts:

```bash
node --test deploy-bot/mcp-preservation.test.cjs
npm test -- --maxWorkers=1 deploy-bot/release-prod.test.mjs deploy-bot/build-inputs.test.mjs deploy-bot/release-evidence.test.mjs deploy-bot/deploy-dev.test.mjs deploy-bot/connector-ro.test.mjs scripts/dev-test.test.mjs scripts/deploy-failure.test.mjs
```

After merging, the owner/executor must restart the **deploy-bot** process from
its configured checkout to load these rules before the next deployment.
`/deploy_prod` excludes `deploy-bot`, so promoting the app alone does not reload
the bot. No restart of `godcrm` is needed to activate this change.
