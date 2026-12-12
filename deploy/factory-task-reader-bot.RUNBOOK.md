# Factory Task Reader Telegram worker

## Scope

Dedicated long-polling worker for `@factorytaskreader_bot` and Agents row `1784/278400`. It accepts only private chats. Any Telegram user must send `/start` before other requests. The identity table contains Telegram ID and display name only: no CRM user is created, no space membership is granted, and the Agents row is not modified.

Telegram documents that `getUpdates` and webhooks are mutually exclusive, that `offset` must be one greater than the highest processed `update_id`, and that long polling should use a positive timeout: https://core.telegram.org/bots/api#getupdates. The worker uses a single PM2 instance, persistent offset and update dedupe. Startup removes an existing webhook without dropping pending updates.

## Activation prerequisites

1. Deploy the committed SHA through the authorized staging process, including migration `121_factory_task_reader_telegram`. Do not run migrations against Ring 0 from a developer shell.
2. Ensure exactly one backing agent-user exists for agent table `1784`, row `278400`. If absent, an authorized administrator creates it through `POST /api/v3/users/create-agent-user`; the worker refuses zero or multiple matches.
3. Choose or create a minimally privileged human/service sender account and set its numeric ID as `FACTORY_TASK_READER_CRM_USER_ID`. It must be allowed to participate in home space `11` and invoke this agent. Do not use the external Telegram identity as a CRM account.
4. Confirm vault reference `factorytaskreader_key` in space `7820`; do not reveal or copy its value into env, logs, tickets or documentation. Supply `SECRETS_MASTER_KEY`, `JWT_SECRET` and PostgreSQL settings through the existing protected runtime environment.
5. Apply `deploy/factory-task-reader-bot.env.example` through the authorized runtime configuration process. Set `INTERNAL_URL` to the same environment's backend and configure an alert webhook if available.

## Staging checks

- Static/unit suites and migration `121` must pass on isolated `godcrm_test:5434` before activation.
- Start exactly one `factory-task-reader` PM2 app. Never run two polling replicas against the same token.
- `curl --fail http://127.0.0.1:5117/health` returns `ok:true`; PM2 logs contain no token or message text.
- With two independent Telegram users who are not members of space `7820`:
  1. Before `/start`, a request receives the start instruction and creates no conversation.
  2. Each user sends `/start`, then `/ticket 278563` and `/tasks`.
  3. Confirm separate external identities and separate CRM conversations, with no new space memberships.
  4. Confirm user A cannot obtain user B's conversation through Telegram; only the configured sender and backing agent are CRM participants.
  5. Redeliver one update and restart the worker. Confirm durable offset/dedupe produces no repeated agent request or Telegram response.
  6. Verify agent failure, response timeout, long-response splitting and Telegram `retry_after` behavior.
- Verify `pm2 save` and the host's authorized PM2 startup configuration so the worker starts after reboot.

## PM2 operations

The app is defined as `factory-task-reader` in `ecosystem.config.cjs`, with one fork, automatic restart and a 45-second graceful shutdown window. Only the authorized deploy/runtime executor may start, restart or stop it.

Health is bound to loopback on port `5117`. External monitoring should request `/health` every 30 seconds and alert on non-200 responses. Three consecutive polling failures also POST a token-free alert to `FACTORY_TASK_READER_ALERT_WEBHOOK_URL` when configured. PM2 restart storms and process exits must page the runtime owner through the existing infrastructure alert channel.

## Recovery and rollback

- Restart recovery: the worker resumes at the persisted offset; `telegram_factory_task_reader_updates` rejects already claimed update IDs and conversations restore by the unique Telegram chat setting.
- A claimed update that crashed mid-processing is not blindly re-invoked, preventing duplicate agent execution. Inspect its `failed`/`processing` status and CRM conversation before any manual replay.
- To roll back activation, the authorized executor stops only `factory-task-reader` and deploys the previous committed application artifact through the normal release path. Do not delete identities, updates, conversations or the vault secret as part of rollback.
- Migration `121` has a down migration, but rolling it back removes dedupe evidence and the conversation uniqueness guard. It requires a separate authorized data-migration decision and must not be used as a routine rollback shortcut.

## Production handoff

Provide the exact committed SHA, focused and serial G9 evidence, migration result, staging health evidence and two-user smoke evidence to the deployment executor. Production activation additionally requires the approved agent prompt configuration. Ring 1 remains NO-TOUCH.
