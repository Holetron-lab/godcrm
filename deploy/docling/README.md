# Docling staging service

Internal PDF/DOCX conversion backend for ADR-211. The CRM backend reaches the allowlist gateway at `http://127.0.0.1:5001`; Docling itself has no host port.

## Fixed release

- `docling-serve-cpu:v1.21.0`, image digest `sha256:c7d56cf78c45ab61406bc2dfebbac562c16e38538393f838991a949577cd3d0a`.
- Docling `2.96.1`; EasyOCR models for English and Russian, RapidOCR artifacts required by the default `auto` warmup/client path, layout and accurate TableFormer models.
- Model volume `godcrm-docling-models-v1-21-0` contains `SHA256SUMS` and `DOCLING_RELEASE`.

## Security boundary

Docling is attached only to an internal Docker network, so runtime conversion cannot download models or call hosted services. A separate gateway network publishes on loopback only and permits exactly `/health`, `/ready`, `/v1/convert/file/async`, `/v1/status/poll/{task_id}` and `/v1/result/{task_id}`. OpenAPI, UI, source-URL conversion, callbacks and every other route return 404. Conversion and task routes require `X-Api-Key`; the upstream health/readiness endpoints are unauthenticated but reachable only through this loopback gateway.

The API key is generated on the target host into `deploy/docling/.env` with mode 0600. It is never printed or transferred into git. The same value must be supplied to the CRM backend through its approved staging secret configuration; do not copy it into agent prompts or chat.

## Install or upgrade staging

Run from a clean committed worktree on the authorized deployment host:

```bash
DEV_HOST=root@<staging-ip> \
DEV_SSH_PORT=22 \
STAGING_EXPECTED_IP=<staging-ip> \
bash deploy/docling/install.sh
```

The installer uses the shared staging lease, transfers only committed `deploy/docling` files, verifies the remote address, preserves an existing `.env`, pulls immutable images, preloads and verifies models, and starts only the Docling containers. It does not sync application source, build, restart or reconfigure the CRM application, its public nginx or its database.

Initial resource envelope: Docling 2 CPU / 8 GiB, one conversion worker, 2 GiB scratch tmpfs; gateway 0.25 CPU / 128 MiB. Source files are limited to 25 MiB and 200 pages, with a 600 second document timeout.

## Runtime checks

```bash
cd /root/production/business-crm/deploy/docling
set -a; . ./.env; set +a
curl -fsS -H "X-Api-Key: $DOCLING_SERVE_API_KEY" http://127.0.0.1:5001/ready
docker compose ps
```

Do not expose the gateway through public nginx. Application rollback is `DOCLING_IMPORT_ENABLED=false`; removing or restarting this service is a separate authorized infra operation. Full PDF/DOCX golden-file and CRM MCP verification remains with the application QA gate.
