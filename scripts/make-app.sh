#!/bin/bash
# Builds "Media Downloader.app", a double-click launcher for this folder.
# Run it again if you move the folder.
set -euo pipefail
cd "$(dirname "$0")/.."
script=$(printf '%s' "$PWD/scripts/launch.sh" | sed 's/[\\"]/\\&/g')
osacompile -o "Media Downloader.app" -e "do shell script \"/bin/bash \" & quoted form of \"$script\""
echo "Made: $PWD/Media Downloader.app"
echo "Double-click it, or drag it to the Dock."
