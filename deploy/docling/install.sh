#!/bin/bash
set -euo pipefail
umask 077

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
DOCLING_IMAGE="quay.io/docling-project/docling-serve-cpu:v1.21.0@sha256:c7d56cf78c45ab61406bc2dfebbac562c16e38538393f838991a949577cd3d0a"
MODEL_VOLUME="godcrm-docling-models-v1-21-0"
REMOTE_DIR="/root/production/business-crm"

if [ "${1:-}" != "--locked" ]; then
  exec bash "$ROOT/scripts/staging-lease.sh" run -- bash "$ROOT/deploy/docling/install.sh" --locked
fi

: "${DEV_HOST:?Set DEV_HOST to the authorized staging SSH target}"
: "${STAGING_EXPECTED_IP:?Set STAGING_EXPECTED_IP to prevent deployment to the wrong host}"
DEV_SSH_PORT=${DEV_SSH_PORT:-22}
[[ "$DEV_HOST" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$ ]] || { echo "Invalid DEV_HOST" >&2; exit 2; }
[[ "$STAGING_EXPECTED_IP" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || { echo "Invalid STAGING_EXPECTED_IP" >&2; exit 2; }
[[ "$DEV_SSH_PORT" =~ ^[0-9]+$ ]] || { echo "Invalid DEV_SSH_PORT" >&2; exit 2; }
git -C "$ROOT" diff --quiet HEAD --
git -C "$ROOT" diff --cached --quiet HEAD --

SSH_OPTIONS=(-p "$DEV_SSH_PORT" -o BatchMode=yes -o ConnectTimeout=15)
export RSYNC_RSH="ssh -p $DEV_SSH_PORT -o BatchMode=yes -o ConnectTimeout=15"

ssh "${SSH_OPTIONS[@]}" "$DEV_HOST" 'true'
manifest=$(mktemp)
trap 'rm -f "$manifest"' EXIT
git -C "$ROOT" ls-tree -rz --name-only HEAD -- deploy/docling > "$manifest"
test -s "$manifest"
ssh "${SSH_OPTIONS[@]}" "$DEV_HOST" "mkdir -p '$REMOTE_DIR/deploy/docling'"
rsync -az --safe-links --from0 --files-from="$manifest" -- "$ROOT/" "$DEV_HOST:$REMOTE_DIR/"

ssh "${SSH_OPTIONS[@]}" "$DEV_HOST" "bash -s -- '$STAGING_EXPECTED_IP' '$DOCLING_IMAGE' '$MODEL_VOLUME' '$REMOTE_DIR'" <<'REMOTE'
set -euo pipefail
umask 077
expected_ip=$1
image=$2
model_volume=$3
remote_dir=$4

address_found=false
for address in $(hostname -I); do
  [ "$address" != "$expected_ip" ] || address_found=true
done
[ "$address_found" = true ] || { echo "Remote address check failed" >&2; exit 1; }

docker version --format '{{.Server.Version}}' >/dev/null
docker compose version >/dev/null

if [ -n "$(ss -lntH "( sport = :5001 )")" ] && [ -z "$(docker ps -a --format '{{.Names}}' | while read -r name; do [ "$name" = godcrm-docling-gateway ] && printf '%s' "$name"; done)" ]; then
  echo "Loopback port 5001 is already occupied by another service" >&2
  exit 1
fi

cd "$remote_dir/deploy/docling"
if [ ! -s .env ]; then
  key=$(openssl rand -hex 32)
  printf 'DOCLING_SERVE_API_KEY=%s\n' "$key" > .env
  unset key
fi
chmod 600 .env
set -a
. ./.env
set +a
[ "${#DOCLING_SERVE_API_KEY}" -eq 64 ] || { echo "Invalid Docling API key length" >&2; exit 1; }

docker compose pull --quiet docling gateway

if ! docker run --rm --user 1001:0 -v "$model_volume:/models:ro" --entrypoint sh "$image" -c '[ "$(cat /models/DOCLING_RELEASE 2>/dev/null)" = v1.21.0 ] && [ -s /models/RapidOcr/onnx/PP-OCRv4/det/ch_PP-OCRv4_det_mobile.onnx ] && sha256sum -c /models/SHA256SUMS >/dev/null 2>&1'; then
  docker run --rm --user 0:0 -v "$model_volume:/models" --entrypoint sh "$image" -c '
    set -eu
    docling-tools models download --output-dir /models layout tableformer rapidocr easyocr
    python -c "from pathlib import Path; from docling.models.stages.ocr.easyocr_model import EasyOcrModel; EasyOcrModel.download_models(recognition_models=[\"cyrillic_g2\"], local_dir=Path(\"/models/EasyOcr\"))"
    printf "%s\n" v1.21.0 > /models/DOCLING_RELEASE
    find /models -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 -r sha256sum > /models/SHA256SUMS
    chown -R 1001:0 /models
  '
fi

docker compose up -d --remove-orphans

ready=false
for _ in $(seq 1 90); do
  if curl -fsS -o /dev/null -H "X-Api-Key: $DOCLING_SERVE_API_KEY" http://127.0.0.1:5001/ready; then
    ready=true
    break
  fi
  sleep 5
done
[ "$ready" = true ] || { echo "Docling did not become ready" >&2; exit 1; }

unauthenticated=$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:5001/v1/status/poll/auth-probe)
[ "$unauthenticated" = 401 ] || [ "$unauthenticated" = 403 ] || { echo "Authentication check failed" >&2; exit 1; }
for path in docs swagger scalar openapi.json ui v1/callback/task/progress v1/convert/source/async; do
  status=$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:5001/$path")
  [ "$status" = 404 ] || { echo "Route allowlist check failed for $path: $status" >&2; exit 1; }
done

docker run --rm --user 1001:0 -v "$model_volume:/models:ro" --entrypoint sh "$image" -c 'sha256sum -c /models/SHA256SUMS >/dev/null'

printf 'health=ready\n'
printf 'authentication=required\n'
printf 'route_allowlist=verified\n'
printf 'model_checksums=verified\n'
printf 'docling_host_ports=%s\n' "$(docker port godcrm-docling)"
printf 'gateway_binding=%s\n' "$(docker port godcrm-docling-gateway)"
printf 'network_internal=%s\n' "$(docker network inspect --format '{{.Internal}}' godcrm-docling-internal)"
printf 'docling_user=%s\n' "$(docker inspect --format '{{.Config.User}}' godcrm-docling)"
printf 'docling_read_only=%s\n' "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' godcrm-docling)"
printf 'docling_memory_bytes=%s\n' "$(docker inspect --format '{{.HostConfig.Memory}}' godcrm-docling)"
printf 'docling_nano_cpus=%s\n' "$(docker inspect --format '{{.HostConfig.NanoCpus}}' godcrm-docling)"
curl -fsS -H "X-Api-Key: $DOCLING_SERVE_API_KEY" http://127.0.0.1:5001/health
printf '\n'
REMOTE
