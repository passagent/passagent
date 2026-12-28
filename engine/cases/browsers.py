"""Runs the conformance cases through engine.wasm in the browsers Playwright has on this machine.
python3 engine/cases/browsers.py [chromium] [firefox] [webkit]"""
import functools, http.server, pathlib, sys, threading
from playwright.sync_api import sync_playwright

root = pathlib.Path(__file__).resolve().parents[2]
engine = next((root / "registry/engine").glob("*.wasm"))

PAGE = r"""async ([engineUrl, casesUrl]) => {
  const module = await WebAssembly.compileStreaming(fetch(engineUrl)), cases = await (await fetch(casesUrl)).json()
  const blob = (s) => { const h = s.replace(/\*(\d+),(..);/g, (_, n, b) => b.repeat(Number(n))); const o = new Uint8Array(h.length / 2); for (let i = 0; i < o.length; i++) o[i] = parseInt(h.substr(2 * i, 2), 16); return o }
  const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
  const wrong = []; let speed = 0
  for (const c of cases) for (const slice of [0n, 10007n]) {
    if (slice && BigInt(c.units) / slice > 2000n) continue
    const x = new WebAssembly.Instance(module, {}).exports
    const put = (b) => { const at = x.e_alloc(b.length); new Uint8Array(x.memory.buffer).set(b, at); return [at, b.length] }
    const args = [...put(blob(c.check)), ...put(blob(c.params)), ...put(blob(c.artifact)), put(blob(c.seed))[0], BigInt(c.fuel)]
    const t = performance.now(); let at
    if (slice) { const h = x.e_run_begin(...args); while (!x.e_run_step(h, slice)); at = x.e_run_result(h) } else at = x.e_run(...args)
    if (c.name === 'loop_5e7') speed = Number(c.units) / (performance.now() - t) / 1000
    const d = new DataView(x.memory.buffer, at), len = d.getUint32(20, true), bytes = (a, n) => hex(new Uint8Array(x.memory.buffer, at + a, n))
    const got = [d.getUint8(0), d.getUint16(2, true), d.getBigUint64(4, true), d.getBigUint64(12, true), bytes(24, 32), bytes(56, len)].join()
    if (got !== [c.status, c.reason, c.score, c.units, c.digest, c.output].join()) wrong.push(c.name + ' ' + got)
  }
  return { count: cases.length, wrong, speed: Math.round(speed) }
}"""


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(root)))
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_port}"
bad = False
with sync_playwright() as p:
    for name in sys.argv[1:] or ["chromium", "firefox", "webkit"]:
        try:
            browser = getattr(p, name).launch()
        except Exception as e:
            print(f"{name}: not available ({str(e).splitlines()[0]})")
            continue
        page = browser.new_page()
        page.goto(f"{base}/no-such-page")
        r = page.evaluate(PAGE, [f"{base}/registry/engine/{engine.name}", f"{base}/engine/cases/cases.json"])
        print(f"{name} {browser.version}: {r['count'] - len(r['wrong'])} of {r['count']} cases agree, {r['speed']} million units per second")
        for w in r["wrong"]:
            print("  ", w)
        bad |= bool(r["wrong"])
        browser.close()
sys.exit(bad)
