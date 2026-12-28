/**
 * Builds the check templates and the registry.
 *   node tools/build-checks.ts           builds checks/ with the pinned toolchain, writes registry/
 *   node tools/build-checks.ts --check   builds and compares with the registry, changes nothing
 * Checks and sample programs are built in a new folder with the paths mapped away, so everybody gets the same bytes.
 * Every sample has to give its verdict, and every vector is run in the engine, before anything is written.
 */
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { hashOf, hex, utf8 } from '../packages/sdk/src/bytes.ts'
import { paramsOf, type Values } from '../packages/sdk/src/encoders.ts'
import { loadEngine, runCheck } from '../packages/sdk/src/engine.ts'
import { buildRegistry, registryProblems, type Manifest, type Parts, type Vector } from '../packages/sdk/src/registry.ts'
import type { RegistryData } from '../packages/sdk/src/view.ts'

const root = join(import.meta.dirname, '..'), registry = join(root, 'registry'), only = process.argv.includes('--check')
const json = <T>(path: string) => JSON.parse(readFileSync(path, 'utf8')) as T
const read = (path: string) => new Uint8Array(readFileSync(path))
/** Order of the templates in the registry, and of the forms. */
const ORDER = ['formula.fit', 'text.placeholders', 'table.sums', 'json.schema', 'text.lines', 'list.phones', 'list.sorted', 'code.match-reference']
const crate = (id: string) => id.replaceAll('.', '-')
const SAMPLES = 'samples/code.match-reference'

type Source = Omit<Manifest, 'checkHash' | 'checkLen' | 'source' | 'vectors'> & { vectors: { name: string; values: Values; artifactText?: string; artifactFile?: string; seed?: string }[] }

const files = new Map<string, Uint8Array>()
const put = (path: string, data: Uint8Array | unknown) => files.set(path, data instanceof Uint8Array ? data : utf8(`${JSON.stringify(data, null, 1)}\n`))

const work = mkdtempSync(join(tmpdir(), 'checks-'))
try {
  const src = join(work, 'src'), target = join(work, 'target'), cargoHome = process.env.CARGO_HOME ?? join(homedir(), '.cargo'), wasm = 'wasm32-unknown-unknown'
  cpSync(join(root, 'checks'), src, { recursive: true })
  const env = { ...process.env, CARGO_TARGET_DIR: target, RUSTFLAGS: `-C link-arg=-zstack-size=65536 --remap-path-prefix=${src}=/src --remap-path-prefix=${cargoHome}=/cargo` }
  const cargo = (...args: string[]) => execFileSync('cargo', ['build', '--release', '--locked', '--target', wasm, ...args], { cwd: src, env, stdio: ['ignore', 'ignore', 'inherit'] })
  cargo(...ORDER.flatMap((id) => ['-p', crate(id)]))
  cargo('-p', 'guests', '--examples')
  const out = join(target, wasm, 'release')

  for (const n of ['reference', 'cheaper', 'wrong', 'generator']) put(`${SAMPLES}/${n}.wasm`, read(join(out, 'examples', `${n}.wasm`)))
  const engineFile = readdirSync(join(registry, 'engine')).find((f) => f.endsWith('.wasm')); if (!engineFile) throw new Error('no engine in registry/engine: run tools/build-engine.sh first')
  const engine = await loadEngine(read(join(registry, 'engine', engineFile)), engineFile.slice(0, 64))

  const manifests: Manifest[] = []
  for (const id of ORDER) {
    const s = json<Source>(join(root, 'checks', crate(id), 'manifest.json')), check = read(join(out, `${crate(id).replaceAll('-', '_')}.wasm`)), checkHash = hashOf(check)
    const bytesOf = (values: Values) => paramsOf(s.fields, Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v && typeof v === 'object' && 'file' in v ? files.get(`${SAMPLES}/${String(v.file)}`)! : v])))
    const run = async (name: string, values: Values, artifact: Uint8Array, seedHex: string): Promise<Vector & { said: string | null }> => {
      const params = bytesOf(values), { verdict: v } = await runCheck(engine, { check, params, artifact, seed: seedHex, fuelLimit: s.fuelLimit })
      return { name, paramsHex: hex(params), artifactHex: hex(artifact), seedHex, fuelLimit: s.fuelLimit, expect: { status: v.status === 'pass' ? 1 : 2, reason: v.reason, score: v.score, units: v.units, outputHash: v.outputHash, digest: v.digest }, said: v.outputText }
    }
    const vectors: Vector[] = []
    const add = ({ said, ...v }: Vector & { said: string | null }) => { vectors.push(v); console.log(`${id.padEnd(22)} ${v.expect.status === 1 ? 'pass' : 'fail'} ${v.expect.reason} ${v.expect.units.padStart(9)}  ${v.name}: ${said}`) }
    for (const x of s.samples) {
      const r = await run(x.label, x.values, utf8(x.artifactText), '00'.repeat(32))
      if (r.expect.reason > 1 || (x.expect === 'pass') !== (r.expect.status === 1)) throw new Error(`${id}: the sample "${x.label}" gives ${r.said ?? `reason ${r.expect.reason}`}`)
      add(r)
    }
    for (const x of s.vectors) add(await run(x.name, x.values, x.artifactFile ? files.get(`${SAMPLES}/${x.artifactFile}`)! : utf8(x.artifactText ?? ''), x.seed ? hashOf(x.seed) : '00'.repeat(32)))
    put(`checks/${checkHash}.wasm`, check)
    const { fields, artifact, samples, vectors: _, ...head } = s
    const m: Manifest = { ...head, checkHash, checkLen: check.length, fields, artifact, source: { repo: null, commit: null, path: `checks/${crate(id)}`, build: 'node tools/build-checks.ts' }, samples, vectors }
    put(`manifests/${id}.json`, m)
    manifests.push(m)
  }

  const parts: Parts = { verifiers: json(join(registry, 'parts/verifiers.json')), mints: json(join(registry, 'parts/mints.json')), jobTypes: json(join(registry, 'parts/job-types.json')) }
  const at = join(registry, 'registry.json'), old = existsSync(at) ? json<RegistryData>(at) : null, make = (updatedAt: number) => buildRegistry(parts, manifests, { engineId: engine.id, updatedAt })
  // The date changes only when something else does.
  const same = old && JSON.stringify(make(old.updatedAt)) === JSON.stringify(old), data = make(same ? old.updatedAt : Math.floor(Date.now() / 1000)), problems = registryProblems(data)
  if (problems.length) throw new Error(problems.join('; '))
  put('registry.json', data)

  if (only) {
    const bad = [...files].filter(([path, b]) => !existsSync(join(registry, path)) || hashOf(read(join(registry, path))) !== hashOf(b)).map(([path]) => path)
    if (bad.length) throw new Error(`not the same as in the registry: ${bad.join(', ')}`)
    console.log(`${files.size} files match`)
  } else {
    for (const d of ['checks', 'manifests', 'samples']) rmSync(join(registry, d), { recursive: true, force: true })
    for (const [path, b] of files) { mkdirSync(join(registry, path, '..'), { recursive: true }); writeFileSync(join(registry, path), b) }
    for (const m of manifests) console.log(`${m.checkHash}  ${String(m.checkLen).padStart(6)} bytes  ${m.id}`)
  }
} finally { rmSync(work, { recursive: true, force: true }) }
