#!/bin/bash
# Try a page of the player in a real browser on a GPU machine (see uicheck.py for the steps format).
#   tools/render/uicheck.sh <web dir> <steps.json> <local out dir>
set -euo pipefail
# Remote render machine (Windows + PowerShell over ssh, Python venv with Playwright in $FARM_DIR\.venv):
#   FARM_HOST  ssh host name or alias of the GPU machine (default: render-host)
#   FARM_DIR   working folder on it, forward slashes (default: C:/viz-render)
FARM_HOST=${FARM_HOST:-render-host}
ID=ui-$(basename "$2" .json); R=${FARM_DIR:-C:/viz-render}; HERE=$(cd "$(dirname "$0")" && pwd)
quiet() { grep -v -i -E "post-quantum|vulnerable|openssh.com/pq|may need to be upgraded" || true; }
ssh "$FARM_HOST" "if (Test-Path $R/jobs/$ID) { Remove-Item -Recurse -Force $R/jobs/$ID }; New-Item -ItemType Directory -Force $R/jobs/$ID | Out-Null" 2>&1 | quiet
scp -q -r "$1" "$FARM_HOST:$R/jobs/$ID/web" 2>&1 | quiet
scp -q "$2" "$FARM_HOST:$R/jobs/$ID/steps.json" 2>&1 | quiet
scp -q "$HERE/uicheck.py" "$FARM_HOST:$R/" 2>&1 | quiet
ssh "$FARM_HOST" "cd $R; .\\.venv\\Scripts\\python.exe uicheck.py jobs/$ID" 2>&1 | quiet
mkdir -p "$3"; scp -q -r "$FARM_HOST:$R/jobs/$ID/out/*" "$3/" 2>&1 | quiet
cat "$3/report.json"
