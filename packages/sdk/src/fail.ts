/** Everything that can go wrong in an action, by the names of INTERFACE.md section 6.2, and how a refusal of the chain becomes one of them. */
import { ERROR_TEXT, errorName } from './errors.ts'
import { RpcDown } from './rpc.ts'
import type { ActionError } from './types.ts'

const SAYS: Record<string, [text: string, retry: boolean]> = {
  wallet_not_connected: ['Connect a wallet first.', true], wallet_rejected: ['The wallet did not sign. Nothing was sent.', true], wallet_unsupported: ['This wallet cannot sign transactions for this network.', false], wrong_network: ['The wallet is on another network.', true],
  insufficient_funds: ['There is not enough in this wallet for that.', true], validation: ['Some fields need another look.', true], unknown_kind: ['This site cannot build this kind of job. The command line tool may be able to.', false],
  blob_too_large: ['A file is larger than allowed.', false], blob_upload_failed: ['A file could not be stored. Try again.', true], blob_missing: ['A file this step needs cannot be fetched right now.', true], hash_mismatch: ['A file does not match the hash on chain, so it was not used.', false],
  simulation_failed: ['The network would not accept this right now.', true], program_error: ['The program refused.', false], blockhash_expired: ['The network did not confirm it in time. Check the page before you try again.', true], reveal_window_closed: ['The time to show the work has passed. The deposit is lost.', false],
  rpc_unavailable: ['Solana does not answer right now.', true], api_unavailable: ['The server does not answer right now.', true], aborted: ['Stopped.', true], not_named_worker: ['This job is for another address.', false], condition_not_met: ['The condition does not hold yet. Nothing was shown, so you can still finish it.', true],
  not_open: ['This is not open yet. Nothing was sent.', true], posting_closed: ['New jobs are not taken any more. Nothing was sent.', false], nothing_due: ['There is nothing to do right now.', true],
}
/** Program errors after which the same call can work a little later. */
const LATER = new Set(['RevealTooEarly', 'VerdictPending', 'NotHead', 'NotAbandoned', 'NotExpired', 'DeadlineNotReached', 'LiveSubmissions', 'ChallengeWindowOpen', 'VoteWindowOpen', 'UnbondNotReady', 'BondLocked', 'BondTooLow', 'GraceNotOver', 'NotResolved', 'VotesUnsettled'])

export class Fail extends Error {
  code: string; program: string | null; retryable: boolean
  constructor(code: string, text?: string, o: { program?: string | null; retryable?: boolean; cause?: unknown } = {}) {
    super(text ?? SAYS[code]?.[0] ?? 'Something went wrong.', o.cause === undefined ? undefined : { cause: o.cause }); this.name = 'Fail'
    this.code = code; this.program = o.program ?? null; this.retryable = o.retryable ?? SAYS[code]?.[1] ?? true
  }
  toError(): ActionError { return { code: this.code, program: this.program, text: this.message, retryable: this.retryable } }
}
export const programFail = (name: string) => new Fail('program_error', ERROR_TEXT[name] ?? SAYS.program_error![0], { program: name, retryable: LATER.has(name) })

/** What a node says about a transaction that did not go through, or would not: `err` as in the JSON-RPC, and the log. */
export function failOf(err: unknown, logs: readonly string[] = []): Fail {
  for (const l of logs) {
    const m = /^Program (\w{32,44}) failed: custom program error: 0x([0-9a-f]+)$/.exec(l); if (!m) continue
    const name = errorName(m[1]!, parseInt(m[2]!, 16)); if (name) return programFail(name)
    break
  }
  const all = logs.join('\n'), e = JSON.stringify(err) ?? ''
  if (/insufficient (lamports|funds)/i.test(all) || /* what a node says of a wallet that has never held anything depends on its version */ /AccountNotFound|InvalidAccountForFee|InsufficientFunds/.test(e)) return new Fail('insufficient_funds')
  if (/BlockhashNotFound/.test(e)) return new Fail('blockhash_expired')
  if (/frozen/i.test(all)) return new Fail('simulation_failed', 'The issuer has frozen a token account this needs.')
  const anchor = /Error Code: (\w+)/.exec(all)
  return new Fail('simulation_failed', `${SAYS.simulation_failed![0]} ${anchor ? `(${anchor[1]})` : e.length < 120 ? `(${e.replace(/["{}[\]]/g, ' ').replace(/\s+/g, ' ').trim()})` : ''}`.trim())
}
/** Turns whatever was thrown into one of the named errors. */
export function asFail(e: unknown): Fail {
  if (e instanceof Fail) return e
  if (e instanceof RpcDown) return new Fail('rpc_unavailable', undefined, { cause: e })
  const x = e as { name?: string; message?: string; code?: unknown }
  if (x?.name === 'AbortError') return new Fail('aborted')
  return new Fail('simulation_failed', x?.message ? `Something went wrong: ${x.message}` : undefined, { cause: e })
}
/** Wallets say "no" in many ways. */
export const walletFail = (e: unknown): Fail => {
  if (e instanceof Fail) return e
  const m = String((e as Error)?.message ?? e).toLowerCase(), code = (e as { code?: number })?.code
  if (code === 4001 || /reject|denied|declin|cancel|closed|abort/.test(m)) return new Fail('wallet_rejected')
  if (/not supported|unsupported|not implemented/.test(m)) return new Fail('wallet_unsupported')
  return new Fail('wallet_rejected', 'The wallet reported an error. Nothing was sent.', { cause: e })
}
