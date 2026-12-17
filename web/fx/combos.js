/* Presets that mix areas (polytopes, 4D spaces, cameras) with the post effects. ring.js merges them into LOOKS. */
const base = { era: "2022", shape: "Circle", motionBlur: false, shiftOnDrops: false, intensity: "auto" };
const poly = { ...base, morph: "off", projection: "stereo", polySpin: "music", polyColor: "layer", polyNodes: true, polyPulse: true };
export const COMBO_LOOKS = {
  "Hyperwarp":      { ...base, color: "Glitch hop", space: "hypersphere", morph: "gentle", particles: 600, shaders: ["warp", "chroma"], shiftOnDrops: true, camera: "dive" },
  "Dodeca bloom":   { ...poly, color: "Glitch hop", space: "120-cell", particles: 600, shaders: ["warp", "quad", "chroma", "shock"], camera: "dive", polyPeel: "core" },
  "Octaplex storm": { ...poly, color: "Electro", space: "24-cell", particles: 400, shaders: ["warp", "chroma", "punch", "shock"], shiftOnDrops: true, camera: "outside" },
  "Nebula cube":    { ...poly, color: "Melodic dubstep", space: "8-cell", particles: 400, shaders: ["nebula", "rays", "grade"], camera: "outside" },
  "Hexa rays":      { ...poly, color: "Melodic dubstep", space: "600-cell", particles: 600, shaders: ["mirror", "chroma", "shock", "rays"], camera: "outside", polyPeel: "core" },
};
