// A new server must not take over while its machine is still slow: it first has to run without a hitch for a while. Until then /api/health says no,
// and the server before it goes on answering. If it never gets calm, the deploy fails and the old one stays.
/** `need`: so many ms in a row without a hitch, looked at twice a second. `probe` asks the server itself, the way a visitor would. */
export function calm({ need, probe, every = 500, slow = 400, log = () => {} }: { need: number; probe: () => Promise<unknown>; every?: number; slow?: number; log?: (s: string) => void }) {
  let since = Date.now(), due = 0, timer: ReturnType<typeof setTimeout> | null = null, done = need <= 0, asking = false, last = 0
  const start = Date.now(), hitch = (why: string) => { const now = Date.now(); since = now; if (now - last > 5000) { last = now; log(`warming up: ${why}, starting to count again`) } }
  const look = () => {
    const now = Date.now(), late = now - due
    if (late > slow) hitch(`the process stood still for ${late} ms`)
    if (!asking) { asking = true; void probe().then(() => { const ms = Date.now() - now; if (ms > slow) hitch(`an answer took ${ms} ms`) }, () => hitch('no answer from itself')).finally(() => { asking = false }) } else if (now - since > slow) hitch('an answer is still missing')
    if (Date.now() - since >= need) { done = true; timer = null; log(`warming up: calm for ${Math.round(need / 1000)} s, ready after ${Math.round((Date.now() - start) / 1000)} s`); return }
    due = Date.now() + every; timer = setTimeout(look, every)
  }
  return { start() { if (done || timer) return; since = Date.now(); due = since + every; timer = setTimeout(look, every) }, stop() { if (timer) clearTimeout(timer); timer = null }, ready: () => done }
}
