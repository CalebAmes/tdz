// The inks every character is printed in: the app's palette (src/styles/tokens.css) as sprite
// colours, so the cast sits in the same print look as the pages. A character may add letters
// of its own on top; it should not redefine these.
export const INKS: Record<string, string> = {
  k: '#140b0a', // outline (warm ink)
  f: '#1c0f0e', // a dark void: visors, screens, the shade under a hat
  H: '#d23b30', // signal red
  L: '#ff7256', // red, highlight
  h: '#8a1f22', // red, shadow (crimson)
  m: '#efe2c8', // paper
  M: '#b3a184', // paper, shadow
  w: '#fff8ec', // paper white
  c: '#fff2d6', // lamp light (eyes, small lights)
  C: '#ffffff', // lamp highlight
  g: '#ff8fb0', // pink, light (code on a screen)
  G: '#a8455e', // pink, dim
  a: '#ffb03a', // sodium amber: "needs you"
  A: '#ffe3a8', // amber highlight
  r: '#ff4a3d', // red light (dead eyes, warning lamps)
  R: '#8a1f22', // red light, dim
  d: '#4d4340', // dead grey
  D: '#7d716b', // dead grey, highlight
  e: '#2b2422', // dead grey, shadow
  s: '#ff4a3d40', // shadow on the ground
  S: '#ff4a3d20', // shadow, edge
  z: '#ff4a3d30', // shadow of the dead
};
