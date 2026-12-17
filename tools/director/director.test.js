/* Checks for web/director.js with a fake ring. Run: tools/director/preview.py ... test (see there). Returns failures. */
import { direct, createDirector } from "./director.js";
export function run(scripts, options) {
  const bad = [], ok = (c, m) => { if (!c) bad.push(m); }, sum = {}, J = JSON.stringify;
  const fake = () => {
    const log = [], r = { log, look: null };
    for (const k of ["snap", "setDrive", "setTension", "impact", "setIntensity", "directorOff"]) r[k] = (...a) => log.push([k, ...a]);
    r.setLook = l => { r.look = l; log.push(["setLook", l]); }; r.getLook = () => r.look; return r;
  };
  const real = performance.now; let wall = 0; performance.now = () => wall;
  try { for (const s of scripts) {
    const plan = direct(s, { options }), id = s.id;
    ok(J(plan) === J(direct(s, { options })), id + ": not deterministic");
    ok(plan.curve.drive.every(x => x >= 0 && x <= 1) && plan.curve.tension.every(x => x >= 0 && x <= 1), id + ": bad curve");
    for (const c of plan.cues) if (c.look) for (const [k, v] of Object.entries(c.look)) if (options[k]) ok((Array.isArray(v) ? v : [v]).every(x => options[k].includes(x)), `${id}: ${k}=${v} not allowed`);
    const byGroup = {};
    for (const x of plan.sections) if (x.drop) { const { shiftOnDrops, ...l } = x.look; (byGroup[x.group] ||= new Set()).add(J(l)); }
    ok(Object.values(byGroup).every(x => x.size === 1), id + ": repeated drop changed look");
    // play through at 60 fps: every impact fires exactly once
    const play = fake(), d = createDirector(play, plan);
    for (let t = 0; t < s.duration; t += 1 / 60) { wall += 1000 / 60; d.update(t); }
    const hits = play.log.filter(x => x[0] === "impact").length;
    ok(hits === plan.cues.filter(c => c.type === "impact").length, id + ": impacts played " + hits);
    // seeking around: right look, no impacts
    const sk = fake(), e = createDirector(sk, plan);
    for (const k of [100, 20, 64, 5, 130, 90, 0, 45].filter(k => k < s.duration - 2)) {
      wall += 17; e.update(k + 0.5);
      const want = plan.cues.filter(c => c.type === "look" && c.t <= k + 0.5).pop();
      ok(J(sk.look) === J(want.look), `${id}: seek ${k} wrong look`);
    }
    ok(!sk.log.some(x => x[0] === "impact"), id + ": seeking fired an impact");
    const own = { space: "mine" }, r2 = fake(); r2.look = own; const q = createDirector(r2, plan); wall += 17; q.update(30); q.stop();
    ok(r2.look === own && r2.log.some(x => x[0] === "directorOff") && r2.log.filter(x => x[0] === "setIntensity").pop()[1] === null, id + ": stop() did not hand the ring back");
    // pause inside the darkness before a drop
    if (plan.holds[0]) {
      const h = plan.holds[0], t = (h[0] + h[1]) / 2, r = fake(), p = createDirector(r, plan);
      const hold = () => r.log.filter(x => x[0] === "setTension").pop()[2];
      wall += 17; p.update(t); ok(hold() === 1, id + ": no hold before drop");
      wall += 17; p.update(t, false); ok(hold() === 0, id + ": paused in the dark");
      wall += 17; p.update(t + 0.01); ok(hold() === 1, id + ": no hold after resume");
      wall += 400; p.update(t + 0.01); ok(hold() === 0, id + ": stalled in the dark");
    }
    sum[id] = [plan.family, plan.cues.filter(c => c.type === "look").length, hits];
  } } finally { performance.now = real; }
  return { n: bad.length, bad: bad.slice(0, 12), sum };
}
