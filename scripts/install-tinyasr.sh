#!/usr/bin/env bash
# Stage a new version in an unused directory. Never mutate the running model.
set -euo pipefail
dest=${1:?Usage: install-tinyasr.sh /absolute/path/to/new-directory}
[[ "$dest" == /* ]]
command -v ffmpeg >/dev/null
mkdir -m 755 -- "$dest"
cd "$dest"
hf=https://huggingface.co/TelegramMessenger/TinyASR/resolve/7a22af6ecb5b28aab96afb92be6b528b079a4d7d/models
runtime=https://raw.githubusercontent.com/dkaraush/tinyasr/39021c5372df3d311c9968583c60331e03ab097b/web
for url in "$runtime/tinyasr.wasm" "$hf/en-ru-uk.tzf.gz" "$hf/silero_vad.onnx.gz"; do
  curl --proto '=https' --proto-redir '=https' --retry 2 --max-time 180 -fsSLO "$url"
done
sha256sum -c - <<'SUMS'
feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7  tinyasr.wasm
5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53  en-ru-uk.tzf.gz
4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13  silero_vad.onnx.gz
SUMS
chmod 644 tinyasr.wasm en-ru-uk.tzf.gz silero_vad.onnx.gz
