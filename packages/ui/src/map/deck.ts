/** How the weather's clouds are seen from about their own height, on the map (clouds.ts) and from a simulated vehicle's camera (sitl/camera). */

const smooth = (v: number): number => {
  const t = Math.min(1, Math.max(0, v))
  return t * t * (3 - 2 * t)
}
/**
 * How much of them a map shows, 0..1. All of them, up to the very height where the view goes through them: they thinned out on the way
 * there, and nobody saw when that was. But from straight above, zoomed in, they are out of the way of the ground. `under`: how far the
 * camera is under them, m; `seen`: how high over them the view from above is; `low`: how high they are over the ground; `tilted`: 0..1.
 */
export const deckSeen = (under: number, seen: number, low: number, tilted: number): number => {
  if (under > 0) return 1
  const s = smooth(seen / Math.max(250, low * 0.7))
  return s + (1 - s) * tilted
}
/** how thick they are about that height, m, either way: in there nothing far off is seen */
const THICK = 30
/** how far one sees in them, m: two thirds of what is there are gone by then */
export const SIGHT = 45
/** How much a camera is in them, 0..1, by how far it is under or over their height. */
export const murkAt = (under: number): number => smooth(1.5 * (1 - Math.abs(under) / THICK))
