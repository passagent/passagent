/** Copies the TypeScript block of docs/INTERFACE.md, section 5, to the places that use it. With --check it only says whether they agree. */
import { readFileSync, writeFileSync } from 'node:fs'

const block = /```ts\n(\/\* -+ primitives[\s\S]*?)```/.exec(readFileSync('docs/INTERFACE.md', 'utf8'))?.[1]
if (!block) throw new Error('docs/INTERFACE.md has no TypeScript block')
const want = `// The TypeScript block of docs/INTERFACE.md, section 5, as it stands there. Change the document first, then run \`node tools/types.ts\`.\n\n${block}`
let off = 0
for (const f of ['packages/sdk/src/types.ts', 'web/src/adapter/types.ts']) {
  if (readFileSync(f, 'utf8') === want) continue
  off++; if (process.argv.includes('--check')) console.error(`${f} differs from docs/INTERFACE.md`); else writeFileSync(f, want)
}
if (off && process.argv.includes('--check')) process.exit(1)
