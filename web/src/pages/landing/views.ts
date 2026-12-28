import type { View } from '../../scene/SandScene'
import { stacked } from '../../lib/env'
const v = (plate: View['plate'], tilt: number, scale: number, o: Partial<View> = {}): View => ({ cam: [0, 0, 5], look: [0, 0, 0], plate, tilt, scale, light: 1, disc: 1, spin: 1, ...o })
/** Where the plate stands in each chapter, for wide and for tall windows. */
export const VIEWS = {
  wide: {
    hero: v([1.08, 0.2, 0], 0.88, 1.12), lock: v([1.1, 0, 0], 0.98, 1.14), work: v([1.1, 0, 0], 0.8, 1.12),
    check: v([1.06, 0, 0], 0.22, 1.12, { disc: 0, spin: 0 }), release: v([1.12, -0.02, 0], 0.5, 1.12),
    same: v([0, -0.2, 0], 0.4, 1.26, { disc: 0, spin: 0 }), away: v([0, -1.62, 0], 0.7, 1.9, { light: 0.3, spin: 0.5 }), bell: v([0, 0.36, 0], 0, 0.96, { disc: 0, spin: 0 }),
  },
  tall: {
    hero: v([0, 0.72, 0], 0.86, 0.6), lock: v([0, 0.52, 0], 0.95, 0.6), work: v([0, 0.52, 0], 0.8, 0.6),
    check: v([0, 0.52, 0], 0.3, 0.6, { disc: 0, spin: 0 }), release: v([0, 0.52, 0], 0.5, 0.6),
    same: v([0, -0.2, 0], 0.3, 0.45, { disc: 0, spin: 0 }), away: v([0, -1.5, 0], 0.7, 1.1, { light: 0.24, spin: 0.5 }), bell: v([0, 0.42, 0], 0, 0.6, { disc: 0, spin: 0 }),
  },
} satisfies Record<string, Record<string, View>>
export type Place = keyof typeof VIEWS.wide
/** The view for this window. In a window that is only a little wide the plate gets smaller with it, so it stays clear of the text. */
export function viewFor(p: Place): View {
  if (stacked()) return VIEWS.tall[p]
  const w: View = VIEWS.wide[p], k = Math.min(1, innerWidth / innerHeight / 1.55)
  return k === 1 ? w : { ...w, scale: w.scale * k, plate: [w.plate[0] * k, w.plate[1], w.plate[2]] }
}
