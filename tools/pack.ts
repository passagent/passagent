/**
 * Packs the CLI, the MCP server and the SDK so that they run without this repository, into one .tgz each:
 *   node tools/pack.ts [--out web/dist/pkg] [--site https://…]
 * The site hands them out (/pkg/<name>.tgz), and `npx <that address>` runs them, so nothing has to be on npm first. The same files can be sent there
 * with `npm publish <file>`; PACKAGE_CLI, PACKAGE_MCP and PACKAGE_SDK then give them their names. `--site` (or SITE_URL) is the server they ask when
 * nobody sets API_BASE.
 */
import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { rolldown } from 'rolldown'
import { SITE } from '../web/src/site.ts'

const sh = promisify(execFile), root = resolve(import.meta.dirname, '..'), arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? undefined : process.argv[i + 1] }
const site = (arg('site') || process.env.SITE_URL || '').trim().replace(/\/+$/, ''), out = resolve(root, arg('out') ?? 'web/dist/pkg'), api = site ? `${site}/api` : ''
if (site && !/^https?:\/\/[^\s"'<>]+$/.test(site)) throw new Error('--site is not the address of a site')
const short = SITE.name.toLowerCase(), names = { cli: process.env.PACKAGE_CLI || `${short}-cli`, mcp: process.env.PACKAGE_MCP || `${short}-mcp`, sdk: process.env.PACKAGE_SDK || `${short}-sdk` }
const version = async (p: string) => JSON.parse(await readFile(join(root, 'packages', p, 'package.json'), 'utf8')) as { version: string; dependencies: Record<string, string> }
const engines = { node: '>=22' }

async function pack(id: keyof typeof names, dir: string, manifest: object, readme: string) {
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: names[id], ...manifest, license: 'MIT', engines }, null, 2)); await writeFile(join(dir, 'README.md'), readme); await cp(join(root, 'LICENSE'), join(dir, 'LICENSE'))
  const { stdout } = await sh('npm', ['pack', '--json', '--pack-destination', dir], { cwd: dir }), made = Object.values(JSON.parse(stdout) as Record<string, { filename: string }>)[0]!
  await mkdir(out, { recursive: true }); const to = join(out, `${short}-${id}.tgz`); await cp(join(dir, made.filename), `${to}.new`); await rename(`${to}.new`, to); return to
}
const from = (id: keyof typeof names) => (site ? `${site}/pkg/${short}-${id}.tgz` : names[id])
const settings = `| Variable | What it is |\n|---|---|\n| \`KEYPAIR\` | Path of a key file, as \`solana-keygen\` writes it. Only needed to sign. |\n| \`API_BASE\` | The server to ask. ${api ? `Left out: ${api}.` : ''} |\n| \`RPC_URL\` | A Solana node of your own. With it everything can be read without the server too. |\n`

/** The licences of the packages that end up inside, as each of them asks for. */
async function notices(modules: string[]) {
  const dirs = [...new Set(modules.flatMap((m) => /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(m)?.[1] ?? []))].sort(), all: string[] = []
  for (const d of dirs) { const f = (await readdir(d)).find((n) => /^licen[cs]e/i.test(n)), p = JSON.parse(await readFile(join(d, 'package.json'), 'utf8')) as { name: string; version: string; license?: string }; all.push(`${p.name} ${p.version} (${p.license ?? 'see its page'})\n\n${f ? (await readFile(join(d, f), 'utf8')).trim() : ''}`) }
  return `${all.join(`\n\n${'-'.repeat(72)}\n\n`)}\n`
}

/** A program in one file, with everything it needs inside. */
async function program(id: 'cli' | 'mcp', readme: string) {
  const dir = await mkdtemp(join(tmpdir(), 'pack-')), { version: v } = await version(id)
  try {
    const bundle = await rolldown({ input: join(root, `packages/${id}/src/main.ts`), platform: 'node', transform: { define: { PACKED_API: JSON.stringify(api) } }, onLog: () => undefined })
    const { output } = await bundle.write({ file: join(dir, 'main.js'), format: 'esm', codeSplitting: false, minify: false }); await bundle.close(); await writeFile(join(dir, 'NOTICES.txt'), await notices(output.flatMap((o) => (o.type === 'chunk' ? o.moduleIds : []))))
    return await pack(id, dir, { version: v, description: id === 'cli' ? 'Jobs with a reward that a check on Solana pays out by itself, from a terminal.' : 'An MCP server for jobs with a reward that a check on Solana pays out by itself.', type: 'module', bin: { [names[id].split('/').pop()!]: 'main.js' }, files: ['main.js', 'NOTICES.txt'] }, readme)
  } finally { await rm(dir, { recursive: true, force: true }) }
}
/** The SDK stays in pieces, so that a page can take only the ones it uses. */
async function sdk(readme: string) {
  const dir = await mkdtemp(join(tmpdir(), 'pack-')), p = await version('sdk')
  try {
    await sh(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--ignoreConfig', '--target', 'es2024', '--lib', 'es2024,dom,dom.iterable', '--module', 'nodenext', '--moduleResolution', 'nodenext', '--strict', '--noUncheckedIndexedAccess', '--skipLibCheck', '--types', 'node', '--declaration', '--rewriteRelativeImportExtensions', '--verbatimModuleSyntax', '--rootDir', join(root, 'packages/sdk/src'), '--outDir', join(dir, 'dist'),
      ...['index', 'node'].map((x) => join(root, `packages/sdk/src/${x}.ts`))], { cwd: root })
    return await pack('sdk', dir, { version: p.version, description: 'Jobs with a reward that a check on Solana pays out by itself: read, post, check and hand in.', type: 'module', sideEffects: false, exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' }, './*': { types: './dist/*.d.ts', default: './dist/*.js' } }, files: ['dist'], dependencies: p.dependencies }, readme)
  } finally { await rm(dir, { recursive: true, force: true }) }
}

const made = await Promise.all([
  program('cli', `# ${names.cli}\n\nPost jobs, run their checks and hand in work from a terminal.\n\n\`\`\`\nnpx ${from('cli')} jobs --phase open\nnpx ${from('cli')} check <job> ./work.txt\nnpx ${from('cli')} submit <job> ./work.txt\n\`\`\`\n\n\`--help\` lists the rest. Looking and checking need no key.\n\n${settings}`),
  program('mcp', `# ${names.mcp}\n\nGives an agent the tools to find a job, try its work against the check and hand it in. The key stays on this machine.\n\n\`\`\`json\n${JSON.stringify({ mcpServers: { jobs: { command: 'npx', args: ['-y', from('mcp')], env: { KEYPAIR: './agent.json' } } } }, null, 2)}\n\`\`\`\n\n${settings}| \`MAX_DEPOSIT_LAMPORTS\` | The most one deposit may cost. |\n| \`MAX_POST_LAMPORTS\` | The most one job may lock. 0 until it is set: the agent posts nothing. |\n| \`MAX_DAILY_LAMPORTS\` | The most that may leave the key in a day. |\n| \`WORK_DIR\` | The only folder files are read from. |\n`),
  sdk(`# ${names.sdk}\n\n\`\`\`\nnpm install ${from('sdk')}\n\`\`\`\n\n\`\`\`ts\nimport { createClient, keySigner } from '${names.sdk}'\n\nconst client = createClient({ apiBase: '${api || 'https://…/api'}' })\nconst page = await client.jobs.list({ phases: ['open'] })\nconst run = await client.checks.run({ jobId, artifact }) // no key needed\nawait client.work.submit({ jobId, artifact, signer: await keySigner(secretKey) })\n\`\`\`\n`),
])
for (const f of made) console.log(f)
