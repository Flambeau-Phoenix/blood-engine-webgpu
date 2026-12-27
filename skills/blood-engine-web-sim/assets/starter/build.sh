#!/usr/bin/env bash
# Usage: ./build.sh [speed|size]   Run inside WSL/Linux with Blood 0.0.22 on PATH.
set -euo pipefail
cd "$(dirname "$0")"
mode="${1:-speed}"
case "$mode" in
  speed) opt=3; wopt=-O3 ;;
  size)  opt=z; wopt=-Oz ;;
  *) echo "usage: $0 [speed|size]" >&2; exit 2 ;;
esac
export PATH="$HOME/.blood/bin:$PATH"

blood check
blood test
mkdir -p dist
blood build . --target wasm32-unknown-unknown --emit cdylib --opt "$opt" -o dist/engine.wasm

if command -v wasm-opt >/dev/null; then
  wasm-opt "$wopt" --enable-simd --enable-bulk-memory --enable-sign-ext \
    --enable-mutable-globals --enable-nontrapping-float-to-int --enable-multivalue \
    dist/engine.wasm -o dist/engine.opt.wasm
  mv dist/engine.opt.wasm dist/engine.wasm
fi
node verify.mjs dist/engine.wasm
