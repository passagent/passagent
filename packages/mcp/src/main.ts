#!/usr/bin/env node
/** Speaks MCP over stdin and stdout. Settings: API_BASE, RPC_URL, KEYPAIR, MAX_DEPOSIT_LAMPORTS, MAX_POST_LAMPORTS, MAX_DAILY_LAMPORTS, WORK_DIR. */
import { join } from 'node:path'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { clientOf, home, signerFrom } from 'escrow-sdk/node'
import { Purse, readLimits } from './limits.ts'
import { createServer } from './server.ts'

try {
  const e = process.env, signer = e.KEYPAIR ? await signerFrom(e) : null, client = clientOf(e), purse = new Purse(readLimits(e), join(home(e), `spent-${signer?.address ?? 'nobody'}.json`))
  serveStdio(() => createServer({ client, signer, purse, workDir: e.WORK_DIR || undefined }), { onerror: (x) => console.error(x.message) })
  // stdout belongs to the protocol
  console.error(`jobs server ready${signer ? `, ${signer.address}` : ', without a key'}`)
} catch (e) { console.error(`error: ${(e as Error).message}`); process.exit(1) }
