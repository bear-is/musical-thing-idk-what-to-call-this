"""Render farm for ring.js looks (runs on a GPU machine; Edge headless via Playwright, GPU WebGL).

    python render.py jobs.json            # jobs.json: {"web": "jobs/<id>/web", "out": "out/<id>", "parallel": 6,
                                          #   "defaults": {...}, "renders": [{"name", "look", "song", "t0", "secs", ...}]}
Each render writes <out>/<name>.mp4 (with the song's audio), <name>_sheet.jpg (12 frames, timestamps) and a line in
<out>/index.json. Root dir (served over http on a free port) = this folder: songs/ and jobs/ live next to it.
Fields: look = preset name | look object | {"preset": name, ...overrides}; song = file in songs/; t0 = song seconds;
secs; fps (30); w,h (960x540); warmup (6 s, runs the ring before t0 so trackers settle); events = [[songT, look|{call,args}]...].
"""
import asyncio, base64, functools, http.server, io, json, subprocess, sys, threading, time
from pathlib import Path

import imageio_ffmpeg
from PIL import Image, ImageDraw
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parent
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()


def serve():
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    h = functools.partial(Quiet, directory=str(ROOT))
    class Server(http.server.ThreadingHTTPServer):
        request_queue_size = 128          # the default of 5 drops module loads when several pages open at once
        def handle_error(self, *a): pass  # pages that close early are fine
    srv = Server(("127.0.0.1", 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv.server_address[1]


def sheet(frames, times, path, cols=4, rows=3):
    pick = [frames[int(i * (len(frames) - 1) / (cols * rows - 1))] for i in range(cols * rows)]
    tpick = [times[int(i * (len(frames) - 1) / (cols * rows - 1))] for i in range(cols * rows)]
    ims = [Image.open(io.BytesIO(f)) for f in pick]
    w, h = ims[0].size; tw, th = w // 2, h // 2
    out = Image.new("RGB", (tw * cols, th * rows))
    d = ImageDraw.Draw(out)
    for i, im in enumerate(ims):
        x, y = (i % cols) * tw, (i // cols) * th
        out.paste(im.resize((tw, th)), (x, y))
        d.text((x + 6, y + 4), f"{tpick[i]:.1f}s", fill=(255, 255, 0))
    out.save(path, quality=88)


async def render_one(browser, port, job, r, outdir, log):
    spec = {**job.get("defaults", {}), **r}
    w, h, fps, secs = spec.get("w", 960), spec.get("h", 540), spec.get("fps", 30), spec.get("secs", 12)
    web = "/" + spec.get("web", job["web"]).strip("/")
    page = await browser.new_page(viewport={"width": w, "height": h})
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
    t = time.time()
    try:
        await page.goto(f"http://127.0.0.1:{port}/harness.html?w={w}&h={h}&fps={fps}&web={web}")
        await page.wait_for_function("window.harnessReady === true")
        info = await page.evaluate("s => window.setup(s)", {**spec, "song": "/songs/" + spec["song"], "web": web})
        warm = int(spec.get("warmup", 6) * fps)
        while warm > 0:
            n = min(warm, 60); await page.evaluate(f"window.step({n}, false)"); warm -= n
        n_total = int(secs * fps)
        name = spec["name"]
        mp4 = outdir / f"{name}.mp4"
        ff = subprocess.Popen([FFMPEG, "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", str(fps), "-c:v", "mjpeg", "-i", "-",
                               "-ss", str(spec.get("t0", 0)), "-t", str(secs), "-i", str(ROOT / "songs" / spec["song"]),
                               "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "22", "-preset", "veryfast",
                               "-c:a", "aac", "-b:a", "160k", "-shortest", str(mp4)], stdin=subprocess.PIPE)
        frames, times = [], []
        done = 0
        while done < n_total:
            n = min(30, n_total - done)
            urls = await page.evaluate(f"window.step({n}, true)")
            for u in urls:
                b = base64.b64decode(u.split(",", 1)[1]); ff.stdin.write(b); frames.append(b)
                times.append(spec.get("t0", 0) + len(times) / fps)
            done += n
        ff.stdin.close(); ff.wait()
        sheet(frames, times, outdir / f"{name}_sheet.jpg")
        # cheap stats: mean brightness + frame-to-frame change, to catch blown-out / black / frozen renders
        small = [Image.open(io.BytesIO(f)).convert("L").resize((64, 36)) for f in frames[:: max(1, fps // 6)]]
        mean = [sum(s.get_flattened_data()) / (64 * 36) for s in small]
        diff = [sum(abs(a - b) for a, b in zip(x.get_flattened_data(), y.get_flattened_data())) / (64 * 36) for x, y in zip(small, small[1:])]
        res = {"name": name, "ok": True, "mp4": mp4.name, "sheet": f"{name}_sheet.jpg", "secs": round(time.time() - t, 1),
               "renderer": info.get("renderer"), "brightness": round(sum(mean) / len(mean), 1), "max_brightness": round(max(mean), 1),
               "motion": round(sum(diff) / max(1, len(diff)), 2), "errors": errs[:5], "spec": {k: v for k, v in spec.items() if k != "events"}}
    except Exception as e:
        res = {"name": spec.get("name"), "ok": False, "error": repr(e)[:500], "errors": errs[:5]}
    await page.close()
    log(res)
    return res


async def main(jobfile):
    job = json.loads(Path(jobfile).read_text(encoding="utf-8"))
    outdir = ROOT / job.get("out", "out/" + Path(jobfile).stem); outdir.mkdir(parents=True, exist_ok=True)
    port = serve()
    results = []
    def log(r):
        results.append(r)
        print(json.dumps({k: r.get(k) for k in ("name", "ok", "secs", "brightness", "motion", "error", "errors")}), flush=True)
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="msedge", headless=True,
                                          args=["--use-angle=d3d11", "--force_high_performance_gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization", "--autoplay-policy=no-user-gesture-required"])
        sem = asyncio.Semaphore(job.get("parallel", 6))
        async def run(r):
            async with sem:
                res = await render_one(browser, port, job, r, outdir, log)
                if not res["ok"] and "Failed to fetch" in res.get("error", ""):
                    results.remove(res); res = await render_one(browser, port, job, r, outdir, log)
                return res
        await asyncio.gather(*(run(r) for r in job["renders"]))
        await browser.close()
    (outdir / "index.json").write_text(json.dumps(sorted(results, key=lambda r: r.get("name") or ""), indent=1))


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
