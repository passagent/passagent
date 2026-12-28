/** The bell whose dome is a double door. `cap` is its own group so the button can be pressed. */
export function Mark({ className, capRef }: { className?: string; capRef?: React.Ref<SVGGElement> }) {
  return (
    <svg className={className} viewBox="28 72 344 245" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" d="M194 122 A146 146 0 0 0 48 268 H194 Z M179 180 v56 a8 8 0 0 1 -16 0 v-56 a8 8 0 0 1 16 0 Z" />
      <path fillRule="evenodd" d="M206 122 A146 146 0 0 1 352 268 H206 Z M237 180 v56 a8 8 0 0 1 -16 0 v-56 a8 8 0 0 1 16 0 Z" />
      <g ref={capRef}><rect x="156" y="76" width="88" height="31" rx="15.5" /></g>
      <rect x="32" y="281" width="336" height="32" rx="16" />
    </svg>
  )
}

/** The mark as sand: points inside the shape, in plate units, with the light side of each grain. */
export function markPoints(count: number, width = 1.7): Float32Array {
  const c = document.createElement('canvas'); c.width = 344; c.height = 245
  const g = c.getContext('2d', { willReadFrequently: true })!
  g.translate(-28, -72)
  for (const d of [
    'M194 122 A146 146 0 0 0 48 268 H194 Z M179 180 v56 a8 8 0 0 1 -16 0 v-56 a8 8 0 0 1 16 0 Z',
    'M206 122 A146 146 0 0 1 352 268 H206 Z M237 180 v56 a8 8 0 0 1 -16 0 v-56 a8 8 0 0 1 16 0 Z',
  ]) g.fill(new Path2D(d), 'evenodd')
  g.beginPath(); g.roundRect(156, 76, 88, 31, 15.5); g.roundRect(32, 281, 336, 32, 16); g.fill()
  const px = g.getImageData(0, 0, 344, 245).data, on: number[] = []
  for (let i = 0; i < 344 * 245; i++) if (px[i * 4 + 3]! > 128) on.push(i)
  const out = new Float32Array(count * 3), k = width / 344
  for (let i = 0; i < count; i++) {
    const p = on[(Math.random() * on.length) | 0]!
    const x = p % 344, y = (p / 344) | 0, at = (u: number, w: number) => u >= 0 && u < 344 && w >= 0 && w < 245 && px[(w * 344 + u) * 4 + 3]! > 128
    out[i * 3] = (x + Math.random() - 172) * k
    out[i * 3 + 1] = (122.5 - y - Math.random()) * k
    // edges towards the light are bright, edges away from it dark, so the pile has a body
    out[i * 3 + 2] = (at(x - 5, y - 6) ? 0 : 0.95) - (at(x + 5, y + 6) ? 0 : 0.9) + Math.random() * 0.5 - 0.2
  }
  return out
}
