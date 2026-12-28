/** Reading a verdict: its sentence, and the one that counts after a dispute. */
import type { Attestation, Verdict } from '../adapter/types'

/** For verdicts that came without a sentence of their own. */
const REASON: Record<string, string> = {
  ok: 'The check accepts it', check_failed: 'The check does not accept it', out_of_fuel: 'The check used up its compute before it was done', trap: 'The check stopped with an error on this work', bad_abi: 'The check program is not built the way a check has to be',
  check_rejected: 'The sandbox does not accept this check program', artifact_missing: 'The work could not be fetched in time', artifact_bad_length: 'The work is not as long as it was said to be', condition_false: 'The account is not in that state',
}
export const textOf = (v: Verdict) => v.outputText || (REASON[v.reasonId] ?? v.reasonId)
/** The answer that stands once nobody can object any more. Null while it can still change. */
export const standing = (a: Attestation | null | undefined): Verdict | null => (a?.state !== 'final' ? null : a.outcome === 'challenge_wins' && a.challenge ? a.challenge.verdict : a.proposed.verdict)
