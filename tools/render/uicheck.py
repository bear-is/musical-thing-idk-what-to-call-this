"""Open a web page of the player in a real browser on a GPU machine and try things out (run through uicheck.sh).

    python uicheck.py <job dir>     job dir has web/ and steps.json; screenshots + report.json go to <job dir>/out

steps.json: {"page": "lab.html", "w": 1400, "h": 900, "steps": [...]}; steps run in order:
  {"click": css} {"select": [css, value]} {"fill": [css, text]} {"key": "q"} {"wait": ms} {"goto": "page.html"}
  {"eval": js, "name": "label"}   the value lands in report.json      {"shot": "name"}
The page is served from localhost on the render machine. GET /api/... is passed on to the player server (MUSIC_API); anything that would
write (PUT/POST) is NOT passed on: it's recorded in the report and answered with {"ok": true}. Your data is safe.
"""
import os
import asyncio, functools, http.server, json, sys, threading, urllib.error, urllib.request
from pathlib import Path

from playwright.async_api import async_playwright

API = os.environ.get("MUSIC_API", "http://localhost:8090")   # the player server
job = Path(sys.argv[1]).resolve(); out = job / "out"; out.mkdir(exist_ok=True)
spec = json.loads((job / "steps.json").read_text(encoding="utf-8"))
writes = []


class H(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        if not self.path.startswith("/api/"):
            return super().do_GET()
        req = urllib.request.Request(API + self.path, headers={k: v for k, v in self.headers.items() if k.lower() == "range"})
        try:
            r = urllib.request.urlopen(req, timeout=30); code = r.status
        except urllib.error.HTTPError as e:
            r, code = e, e.code
        body = r.read()
        self.send_response(code)
        for k in ("Content-Type", "Content-Range", "Accept-Ranges"):
            if r.headers.get(k): self.send_header(k, r.headers[k])
        self.send_header("Content-Length", str(len(body))); self.end_headers()
        try: self.wfile.write(body)
        except OSError: pass
    def write(self):
        n = int(self.headers.get("Content-Length") or 0)
        writes.append({"method": self.command, "path": self.path, "body": self.rfile.read(n).decode("utf-8", "replace")[:4000]})
        self.send_response(200); self.send_header("Content-Type", "application/json"); self.end_headers(); self.wfile.write(b'{"ok": true}')
    do_PUT = do_POST = do_DELETE = write


async def main():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(H, directory=str(job / "web")))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}/"
    rep = {"errors": [], "values": {}, "failed": None}
    async with async_playwright() as p:
        b = await p.chromium.launch(channel="msedge", headless=True, args=["--use-angle=d3d11", "--force_high_performance_gpu", "--ignore-gpu-blocklist",
                                    "--enable-gpu-rasterization", "--autoplay-policy=no-user-gesture-required", "--mute-audio"])
        page = await b.new_page(viewport={"width": spec.get("w", 1400), "height": spec.get("h", 900)})
        page.set_default_timeout(8000)
        page.on("pageerror", lambda e: rep["errors"].append(str(e)))
        page.on("console", lambda m: rep["errors"].append(m.text) if m.type == "error" else None)
        await page.goto(base + spec["page"]); await page.wait_for_timeout(1500)
        for i, s in enumerate(spec["steps"]):
            try:
                if "click" in s: await page.click(s["click"])
                if "select" in s: await page.select_option(*s["select"])
                if "fill" in s: await page.fill(*s["fill"])
                if "key" in s: await page.keyboard.press(s["key"])
                if "goto" in s: await page.goto(base + s["goto"])
                if "eval" in s: rep["values"][s.get("name", str(i))] = await page.evaluate(s["eval"])
                if "wait" in s: await page.wait_for_timeout(s["wait"])
                if "shot" in s: await page.screenshot(path=str(out / f"{s['shot']}.png"))
            except Exception as e:
                rep["failed"] = {"step": i, "what": s, "error": str(e)[:400]}
                await page.screenshot(path=str(out / "failed.png"))
                break
        await b.close()
    rep["writes_blocked"] = writes
    (out / "report.json").write_text(json.dumps(rep, indent=1, ensure_ascii=False), encoding="utf-8")


asyncio.run(main())
