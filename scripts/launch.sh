#!/bin/bash
# Starts the app in the background; "Media Downloader.app" runs this.
# Apps opened from Finder don't get the shell's PATH, so look for Node ourselves.
# Anything printed to stderr before a failing exit shows up as an alert.
cd "$(dirname "$0")/.." || exit 1
PORT="${PORT:-8765}"

node=""
for n in "$(command -v node)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.volta/bin/node; do
  [ -x "$n" ] || continue
  major=$("$n" -p 'process.versions.node.split(".")[0]' 2>/dev/null)
  if [ "${major:-0}" -ge 20 ]; then node="$n"; break; fi
done
if [ -z "$node" ]; then
  echo "Media Downloader needs Node.js 20 or newer. Install it from nodejs.org, then try again." >&2
  exit 1
fi

# server.js opens the browser itself. If the app is already running, it just
# opens the page and exits.
PORT="$PORT" nohup "$node" server.js >>app.log 2>&1 </dev/null &

for _ in $(seq 1 60); do
  curl -fs -o /dev/null --max-time 2 "http://127.0.0.1:$PORT/" && exit 0
  sleep 0.5
done
echo "Media Downloader didn't start. The reason is at the end of app.log in $PWD." >&2
exit 1
