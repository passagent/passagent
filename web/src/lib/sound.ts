/** Two knocks on a wooden door, made in the browser. Plays only after a click, and only while sound is on. */
let ctx: AudioContext | null = null
const KEY = 'knock-sound'
let on = true
try { on = localStorage.getItem(KEY) !== 'off' } catch { /* storage may be blocked */ }
const subs = new Set<() => void>()
export const sound = {
  get on() { return on },
  toggle() { on = !on; try { localStorage.setItem(KEY, on ? 'on' : 'off') } catch { /* same */ } subs.forEach((f) => f()); if (on) sound.knock() },
  subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f) } },
  /** knock, knock. `low` is one dull knock, for a check that did not pass. */
  knock(low = false) {
    if (!on) return
    try {
      ctx ??= new AudioContext()
      void ctx.resume()
      const t = ctx.currentTime + 0.01, out = ctx.createGain(); out.gain.value = 0.34; out.connect(ctx.destination)
      if (low) { hit(ctx, out, 98, t, 0.9, 0.2); return }
      hit(ctx, out, 196, t, 1, 0.15); hit(ctx, out, 233, t + 0.21, 0.95, 0.19)
    } catch { /* no audio device */ }
  },
}
function hit(c: AudioContext, out: AudioNode, f: number, t: number, v: number, len: number) {
  // the body of the door, falling in pitch as it gives, with two woody overtones that die first
  for (const [k, a, d] of [[1, 1, 1], [2.3, 0.38, 0.5], [4.1, 0.16, 0.28]] as const) {
    const o = c.createOscillator(), g = c.createGain()
    o.frequency.setValueAtTime(f * k * 1.7, t); o.frequency.exponentialRampToValueAtTime(f * k, t + 0.022)
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(v * a, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + len * d)
    o.connect(g).connect(out); o.start(t); o.stop(t + len * d + 0.03)
  }
  // the knuckle: a few milliseconds of noise
  const n = c.createBufferSource(), b = c.createBuffer(1, Math.ceil(c.sampleRate * 0.02), c.sampleRate), x = b.getChannelData(0), band = c.createBiquadFilter(), g = c.createGain()
  for (let i = 0; i < x.length; i++) x[i] = (Math.random() * 2 - 1) * (1 - i / x.length) ** 2
  n.buffer = b; band.type = 'bandpass'; band.frequency.value = f * 9; band.Q.value = 0.8; g.gain.value = v * 0.7
  n.connect(band).connect(g).connect(out); n.start(t)
}
