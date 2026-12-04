#!/bin/sh
# Том node_modules при первом запуске пустой: зависимости ставятся из lock-файла.
set -e
if [ ! -d node_modules/vite ]; then
  echo "==> node_modules пуст — npm ci"
  npm ci
fi
if [ "$#" -eq 0 ]; then
  exec npm run dev -- --host 0.0.0.0 --port 5173
fi
exec "$@"
