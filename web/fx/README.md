# web/fx: extra effects for ring.js

All effects are values of the look's `shaders[]` list and can be combined freely. Each one scales with a single
live **intensity** (0 = calm, 1 = the drop), so one look is calm in a breakdown and goes wild on the drop.

## Look keys
| key | values | meaning |
|---|---|---|
| `shaders[]` | see table below (plus the old split, zoom, kaleido, tunnel, crt, ethereal, soap) | effects to run |
| `intensity` | `"auto"` (default) or a number 0..1 | auto = from the music; a number pins it |
| `photosafe` | `true` (default) / `false` | caps flashes at 3 per second and 60% white |
| `fxDebug` | `true` / `false` | draws bars bottom-left: intensity (red), raw energy (green), drop (blue), glitch/flash (cyan) |

API: `ring.setIntensity(v)` overrides live (`null` goes back to the look / auto), `ring.getIntensity()`, `ring.fxDebug()`.

## Effects
| value | what it does | driven by |
|---|---|---|
| `warp` | MilkDrop-style feedback: previous frame zoomed out, rotated and sine-warped, with decay (replaces the accumulation pass, so it overrides `tunnel`/`motionBlur`) | bass clock, kicks, intensity |
| `echo` | trails that collapse inward toward the orb (feedback, no warp) | intensity |
| `chroma` | chromatic aberration, grows with radius × kicks | kicks × intensity |
| `punch` | zoom pulse + radial blur on each kick | kicks × intensity |
| `shock` | shockwave ring (displacement + a thin palette-coloured light ring) from the orb on kicks, big one on the drop | kicks, drop |
| `rays` | god rays streaming out of the bright orb | intensity, kicks |
| `streak` | anamorphic horizontal light streaks from the glow | intensity, kicks |
| `flash` | white flash on the drop (and small ones on kicks when intensity > 0.72), about 90 ms decay | drop, kicks |
| `glitch` | sliced rows shifted sideways, RGB split, palette-tinted blocks; fires on fills (hi-hat/snare flux) and on the drop | fills, drop |
| `mirror` / `quad` | 2-way / 4-way mirror symmetry; the axis turns slowly, faster in drops | intensity |
| `fisheye` | barrel lens | intensity, kicks |
| `nebula` | domain-warped fBm smoke in palette colours behind the orb (quarter resolution) | bass clock, intensity |
| `grade` | contrast curve, palette-tinted blacks, vignette, film grain | intensity |
| `haze` | heat-haze shimmer | intensity |
| `edges` | Sobel edge glow in palette colours | intensity |
| `sort` | fake pixel sort: bright pixels drip downward in noisy column bands | intensity |
| `thermal` | luminance through an ironbow map (black, indigo, magenta, orange, white) | intensity |
| `poster` | pop-art bands: luminance in a few steps, each a palette colour | intensity |
| `leaks` | soft palette-coloured light leaks drifting along the edges | intensity, kicks |

## Intensity (auto)
Loudness and sub-bass (30-90 Hz) are compared with the song's own running range (slowly forgetting extremes), mixed
55/45, smoothstepped, with a fast attack and a slow release. A drop detector (the mix jumps more than 0.38 above its
3 s average to over 0.7, 8 s cooldown) pins intensity to 1 and fires the flash, the big shockwave and a glitch burst.

## Cost
One extra full-screen pass when any post effect is on (plus a quarter-res pass for `nebula`). The feedback effects reuse
ring.js's accumulation pass, so they cost nothing extra. Rough texture fetches per pixel: rays 28, streak 33, sort 10,
punch 8-24, edges 4, the rest 1-3.
