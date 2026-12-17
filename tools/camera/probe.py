"""Run on the render machine from FARM_DIR (see probe.sh): python probe.py <jobid> <out.json> <spec.json>
spec: {"runs":[{"name","song","look","t0","secs","fps"}]}. Logs ring.cameraState() every frame (no capture)."""
import asyncio, json, sys
sys.path.insert(0, ".")
import render
from playwright.async_api import async_playwright
JS = """n => { const out = []; for (let i = 0; i < n; i++) { window.step(1, false); const s = window.ring.cameraState();
  out.push([+window.__songT.toFixed(3), +(s.loud||0).toFixed(3), +(s.energy||0).toFixed(3), +(s.drive||0).toFixed(3), +(s.groove||0).toFixed(3),
   +(s.tension||0).toFixed(3), +(s.inDrop||0).toFixed(3), s.dropState||0, s.hit?1:0, s.cut?1:0, (s.eye||[0,0,0]).map(x=>+x.toFixed(2)),
   (s.fwd||[0,0,1]).map(x=>+x.toFixed(4)), (s.up||[0,1,0]).map(x=>+x.toFixed(4)), +(s.focal||0).toFixed(1), s.mode||"", +(s.trauma||0).toFixed(3), +s.period.toFixed(3), +s.phase.toFixed(3)]); }
  return out; }"""
async def one(b, port, job, r):
    pg = await b.new_page(viewport={"width": 320, "height": 180})
    errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    fps = r.get("fps", 30)
    await pg.goto(f"http://127.0.0.1:{port}/harness.html?w=320&h=180&fps={fps}&web=/jobs/{job}/web")
    await pg.wait_for_function("window.harnessReady === true")
    e = await pg.evaluate("async s => { try { await window.setup(s); return null; } catch (e) { return String(e.message || e); } }", {**r, "song": "/songs/" + r["song"], "web": f"/jobs/{job}/web", "warmup": r.get("warmup", 6)})
    if e: print("SETUP ERROR", e); await pg.close(); return r["name"], {"rows": [], "errors": [e]}
    rows = []; n = int((r.get("secs", 30) + r.get("warmup", 6)) * fps)
    while n > 0:
        k = min(300, n); rows += await pg.evaluate(JS, k); n -= k
    await pg.close()
    return r["name"], {"rows": rows, "errors": errs[:5]}
async def m():
    job, outp, specp = sys.argv[1:4]
    spec = json.load(open(specp)); port = render.serve()
    async with async_playwright() as p:
        b = await p.chromium.launch(channel="msedge", headless=True, args=["--use-angle=d3d11", "--force_high_performance_gpu", "--ignore-gpu-blocklist"])
        sem = asyncio.Semaphore(4)
        async def run(r):
            async with sem: return await one(b, port, job, r)
        res = dict(await asyncio.gather(*(run(r) for r in spec["runs"])))
        await b.close()
    json.dump(res, open(outp, "w"))
asyncio.run(m())
