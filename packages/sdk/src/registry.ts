/**
 * The registry: what a front end lists. registry/registry.json holds all of it in the shape of INTERFACE.md, so a
 * page can fetch that one file; tools/build-checks.ts puts it together from the manifests and the parts.
 */
import { hashOf, isAddress } from './bytes.ts'
import { NATIVE_MINT, REPLAY_VERIFIER, STATE_VERIFIER } from './programs.ts'
import type { FieldSpec, Hex32, JobTypeInfo, MintInfo, TemplateInfo, TemplateSample, U64, VerifierInfo } from './types.ts'
import type { RegistryData } from './view.ts'

/** A template manifest, DESIGN.md section 9. */
export interface Manifest {
  v: 1; id: string; version: number; abi: 'check.v1'
  label: string; summary: string; rule: string; covers: string; notCovered: string; complete: boolean
  checkHash: Hex32; checkLen: number; fuelLimit: U64
  fields: FieldSpec[]
  artifact: { description: string; accept: string; maxLen: number }
  /** `repo` and `commit` are null until the source is public. */
  source: { repo: string | null; commit: string | null; path: string; build: string }
  samples: TemplateSample[]
  vectors: Vector[]
}
/** A run that a build of the check has to repeat bit for bit. */
export interface Vector {
  name: string; paramsHex: string; artifactHex: string; seedHex: Hex32; fuelLimit: U64
  expect: { status: number; reason: number; score: U64; units: U64; outputHash: Hex32; digest: Hex32 }
}
/** The parts that are written by hand. Verifiers are named, not addressed: 'state' or 'replay'. */
export interface Parts {
  verifiers: Omit<VerifierInfo, 'id'>[]
  mints: MintInfo[]
  jobTypes: (Omit<JobTypeInfo, 'fields' | 'defaults' | 'verifier'> & { verifier: string; /** null: those of the template */ fields: FieldSpec[] | null; defaults: { deadlineSecs: number; verdictTimeoutSecs: number; /** 'template': its manifest's */ fuelLimit: U64 | 'template' | null } })[]
}

const PROGRAMS: Record<string, string> = { state: STATE_VERIFIER, replay: REPLAY_VERIFIER }
const program = (name: string) => { const id = PROGRAMS[name]; if (!id) throw new Error(`no verifier is named ${name}`); return id }

export function templateInfo(m: Manifest): TemplateInfo {
  const { id, version, label, summary, rule, covers, notCovered, complete, checkHash, checkLen, fields, artifact, fuelLimit, samples, source } = m
  return { id, version, label, summary, rule, covers, notCovered, complete, checkHash, checkLen, verifier: REPLAY_VERIFIER, fields, artifact, fuelLimit, sourceUrl: source.repo && `${source.repo}/tree/${source.commit ?? 'main'}/${source.path}`, samples }
}

/** Puts manifests and parts together. */
export function buildRegistry(parts: Parts, manifests: Manifest[], o: { engineId: Hex32; updatedAt: number }): RegistryData {
  const templates = manifests.map(templateInfo)
  const jobTypes = parts.jobTypes.map((j): JobTypeInfo => {
    const t = templates.find((x) => x.id === j.templateId)
    if (j.templateId && !t) throw new Error(`${j.id} names the template ${j.templateId}, which is not there`)
    const fields = j.fields ?? t?.fields, fuelLimit = j.defaults.fuelLimit === 'template' ? t?.fuelLimit : j.defaults.fuelLimit
    if (!fields || fuelLimit === undefined) throw new Error(`${j.id} takes its fields from a template and has none`)
    return { ...j, verifier: program(j.verifier), fields, defaults: { ...j.defaults, fuelLimit } }
  })
  const verifiers = parts.verifiers.map((v): VerifierInfo => ({ id: program(v.name), ...v, replay: { ...v.replay, engineId: v.replay.mode === 'engine' ? o.engineId : null } }))
  return { version: 1, updatedAt: o.updatedAt, verifiers, mints: parts.mints, templates, jobTypes }
}

/** What is wrong with a registry file, in words. Empty when a front end can use it. */
export function registryProblems(r: RegistryData): string[] {
  const out: string[] = [], need = (ok: unknown, text: string) => { if (!ok) out.push(text) }, isHash = (h: unknown) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)
  for (const [name, list] of Object.entries({ verifiers: r.verifiers, mints: r.mints, templates: r.templates, 'job types': r.jobTypes })) {
    if (!Array.isArray(list)) { out.push(`there are no ${name}`); continue }
    need(new Set(list.map((x) => x.id)).size === list.length, `two ${name} have the same id`)
  }
  if (out.length) return out
  for (const v of r.verifiers) need(isAddress(v.id), `the verifier ${v.name} has no address`)
  for (const m of r.mints) need(isAddress(m.id) && m.decimals >= 0 && m.decimals <= 18, `the mint ${m.symbol} is not valid`)
  need(r.mints.some((m) => m.id === NATIVE_MINT), 'SOL is not among the mints')
  for (const t of r.templates) {
    need(isHash(t.checkHash) && t.checkLen > 0, `${t.id} has no check`)
    need(r.verifiers.some((v) => v.id === t.verifier), `${t.id} names a verifier that is not listed`)
    for (const [, key] of t.rule.matchAll(/\{(\w+)\}/g)) need(t.fields.some((f) => f.key === key && f.required && !f.when), `the rule of ${t.id} names ${key}, which is not a required field`)
    need(t.samples.length % 2 === 0 && t.samples.every((s, i) => s.expect === (i % 2 ? 'fail' : 'pass')), `the samples of ${t.id} are not in pairs`)
  }
  for (const j of r.jobTypes) {
    need(r.verifiers.some((v) => v.id === j.verifier), `${j.id} names a verifier that is not listed`)
    need(j.templateId === null || r.templates.some((t) => t.id === j.templateId), `${j.id} names a template that is not listed`)
    for (const f of j.fields) need(!f.when || j.fields.some((x) => x.key === f.when!.key), `${j.id}: ${f.key} depends on a field that is not there`)
  }
  return out
}

/** Reads a registry that came as JSON. `sourceBase` is where the source can be read, when it is public: '<repo>/tree/<commit>'. */
export function parseRegistry(json: unknown, o: { sourceBase?: string | null } = {}): RegistryData {
  const r = json as RegistryData, problems = json && typeof json === 'object' ? registryProblems(r) : ['this is no registry']
  if (problems.length) throw new Error(`The registry cannot be used: ${problems.join('; ')}.`)
  return o.sourceBase ? { ...r, templates: r.templates.map((t) => ({ ...t, sourceUrl: `${o.sourceBase!.replace(/\/+$/, '')}/${sourcePath(t.id)}` })) } : r
}
export const sourcePath = (templateId: string): string => `checks/${templateId.replaceAll('.', '-')}`

/** Node only: the registry folder with the check programs and the engine, every file compared with its hash. */
export function readRegistry(dir: string, o: { sourceBase?: string | null } = {}): { data: RegistryData; engine: { id: Hex32; bytes: Uint8Array }; checks: Map<Hex32, Uint8Array> } {
  const fs = process.getBuiltinModule('node:fs'), data = parseRegistry(JSON.parse(fs.readFileSync(`${dir}/registry.json`, 'utf8')), o)
  const file = (path: string, id: Hex32) => { const bytes = new Uint8Array(fs.readFileSync(`${dir}/${path}/${id}.wasm`)); if (hashOf(bytes) !== id) throw new Error(`${path}/${id}.wasm does not have the hash in its name`); return bytes }
  const engineId = data.verifiers.find((v) => v.replay.engineId)?.replay.engineId; if (!engineId) throw new Error('The registry names no engine.')
  return { data, engine: { id: engineId, bytes: file('engine', engineId) }, checks: new Map(data.templates.map((t) => [t.checkHash, file('checks', t.checkHash)])) }
}
