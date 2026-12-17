#!/bin/bash
# Render looks on a remote GPU machine over ssh.
#   tools/render/farm.sh <web dir> <jobs.json> <local out dir>
# Uploads the web dir as jobs/<id>/web, runs render.py there, pulls back mp4s, contact sheets and index.json.
# <id> = basename of jobs.json without .json (keep it unique per experiment). The GPU machine must be awake.
# Remote render machine (Windows + PowerShell over ssh, Python venv with Playwright in $FARM_DIR\.venv):
#   FARM_HOST  ssh host name or alias of the GPU machine (default: render-host)
#   FARM_DIR   working folder on it, forward slashes (default: C:/viz-render)
FARM_HOST=${FARM_HOST:-render-host}
set -euo pipefail
WEB=$1; JOBS=$2; OUT=$3
ID=$(basename "$JOBS" .json)
HERE=$(cd "$(dirname "$0")" && pwd)
R=${FARM_DIR:-C:/viz-render}
quiet() { grep -v -i -E "post-quantum|vulnerable|openssh.com/pq|may need to be upgraded" || true; }
ssh "$FARM_HOST" "New-Item -ItemType Directory -Force $R/jobs/$ID | Out-Null; if (Test-Path $R/jobs/$ID/web) { Remove-Item -Recurse -Force $R/jobs/$ID/web }" 2>&1 | quiet
scp -q -r "$WEB" "$FARM_HOST:$R/jobs/$ID/web" 2>&1 | quiet
python3 - "$JOBS" "$ID" > /tmp/farm-$ID.json <<'EOF'
import json, sys
j = json.load(open(sys.argv[1])); j["web"] = f"jobs/{sys.argv[2]}/web"; j["out"] = f"out/{sys.argv[2]}"
print(json.dumps(j))
EOF
scp -q /tmp/farm-$ID.json "$FARM_HOST:$R/jobs/$ID/jobs.json" 2>&1 | quiet
scp -q "$HERE/render.py" "$HERE/harness.html" "$FARM_HOST:$R/" 2>&1 | quiet
ssh "$FARM_HOST" "cd $R; if (Test-Path out/$ID) { Remove-Item -Recurse -Force out/$ID }; .\\.venv\\Scripts\\python.exe render.py jobs/$ID/jobs.json" 2>&1 | quiet
mkdir -p "$OUT"
scp -q -r "$FARM_HOST:$R/out/$ID/*" "$OUT/" 2>&1 | quiet
echo "results in $OUT"
