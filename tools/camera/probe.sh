#!/bin/bash
# probe.sh <web dir> <spec.json> <local out.json>   then: python3 vel.py <out.json> <fps> (speeds, spikes, stillness)
set -euo pipefail
# Remote render machine (Windows + PowerShell over ssh, Python venv with Playwright in $FARM_DIR\.venv):
#   FARM_HOST  ssh host name or alias of the GPU machine (default: render-host)
#   FARM_DIR   working folder on it, forward slashes (default: C:/viz-render)
FARM_HOST=${FARM_HOST:-render-host}
WEB=$1; SPEC=$2; OUT=$3; ID=camprobe; R=${FARM_DIR:-C:/viz-render}
q() { grep -v -i -E "post-quantum|vulnerable|openssh.com/pq|may need to be upgraded" || true; }
ssh "$FARM_HOST" "New-Item -ItemType Directory -Force $R/jobs/$ID | Out-Null; if (Test-Path $R/jobs/$ID/web) { Remove-Item -Recurse -Force $R/jobs/$ID/web }" 2>&1 | q
scp -q -r "$WEB" "$FARM_HOST:$R/jobs/$ID/web" 2>&1 | q
scp -q "$SPEC" "$FARM_HOST:$R/jobs/$ID/spec.json" 2>&1 | q
scp -q "$(dirname $0)/probe.py" "$FARM_HOST:$R/probe.py" 2>&1 | q
ssh "$FARM_HOST" "cd $R; .\\.venv\\Scripts\\python.exe probe.py $ID jobs/$ID/out.json jobs/$ID/spec.json" 2>&1 | q
scp -q "$FARM_HOST:$R/jobs/$ID/out.json" "$OUT" 2>&1 | q
echo done $OUT
