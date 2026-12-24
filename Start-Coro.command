#!/bin/zsh
cd "$(dirname "$0")" || exit 1
# Finder and an interactive shell may resolve different Node installations.
unset CORO_FRONTEND_PORT CORO_BACKEND_PORT
for bin in "${commands[node]:h}" /opt/homebrew/opt/node@22/bin /usr/local/opt/node@22/bin /usr/local/bin /opt/homebrew/bin; do
  [[ -x "$bin/node" ]] || continue
  if "$bin/node" --input-type=module -e 'import {supportedNode} from "./scripts/runtime.mjs"; process.exit(supportedNode(process.version) ? 0 : 1)' 2>/dev/null; then
    export PATH="$bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
    exec "$bin/node" scripts/start.mjs
  fi
done
echo "Coro 需要 Node.js 22.12+ (22.x)、24.x 或 26+。请安装后重新打开。"
exit 1
