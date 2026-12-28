/** The real thing: the SDK behind the members of `Adapter`, signed by the connected wallet. */
import { Client } from 'escrow-sdk/client'
import { Fail } from 'escrow-sdk/fail'
import type { Signer } from 'escrow-sdk/send'
import type { SolanaSignTransactionFeature } from '@solana/wallet-standard-features'
import { CONFIG } from '../../config'
import type { WalletSession } from '../../wallet/store'
import type { Adapter } from '../types'
import { runInWorker } from './engine'
import { pendingStore } from './pending'

export const client = new Client({ apiBase: CONFIG.apiBase, rpcUrl: CONFIG.rpcUrl || undefined, store: pendingStore(), run: runInWorker })

const signers = new WeakMap<WalletSession, Signer>()
/** The connected account as something that signs. The key stays in the wallet; it is handed the finished transaction and gives it back signed. */
function signerOf(s: WalletSession): Signer {
  const have = signers.get(s); if (have) return have
  const sign = async (txs: Uint8Array[]) => {
    const f = (s.wallet.features as Partial<SolanaSignTransactionFeature>)['solana:signTransaction']
    if (!f) throw new Fail('wallet_unsupported')
    if (!s.account.chains.includes(CONFIG.chain)) throw new Fail('wrong_network')
    return (await f.signTransaction(...txs.map((transaction) => ({ account: s.account, chain: CONFIG.chain, transaction })))).map((x) => x.signedTransaction)
  }
  const signer: Signer = { address: s.address, signTransaction: async (t) => (await sign([t]))[0]!, signTransactions: sign }
  signers.set(s, signer); return signer
}

type Act = { [K in keyof Adapter<Signer>]: Adapter<Signer>[K] extends (s: Signer, ...a: never[]) => Promise<unknown> ? K : never }[keyof Adapter<Signer>]
const ACTIONS = ['postJob', 'submitWork', 'resumeReveal', 'advanceJob', 'refundJob', 'closeJob', 'closeSubmission', 'bondRunner', 'requestUnbond', 'withdrawBond', 'postVerdict', 'challengeVerdict', 'voteOnDispute', 'resolveDispute', 'claimVoteShare'] as const satisfies readonly Act[]
const actions = Object.fromEntries(ACTIONS.map((k) => [k, (s: WalletSession, ...rest: unknown[]) => (client[k] as (s: Signer | null, ...a: unknown[]) => unknown)(s ? signerOf(s) : null, ...rest)])) as unknown as Pick<Adapter<WalletSession>, (typeof ACTIONS)[number]>

export const liveAdapter: Adapter<WalletSession> = {
  sample: false,
  getHealth: client.getHealth, getProtocol: client.getProtocol, getRegistry: client.getRegistry, getStats: client.getStats, listJobs: client.listJobs, getJob: client.getJob, getSubmission: client.getSubmission, listWorkers: client.listWorkers, getWorker: client.getWorker,
  listPools: client.listPools, listRunners: client.listRunners, getRunner: client.getRunner, listDisputes: client.listDisputes, getAccount: client.getAccount, listEvents: client.listEvents, subscribe: client.subscribe,
  quotePostJob: client.quotePostJob, quoteSubmit: client.quoteSubmit, quoteBond: client.quoteBond, replaySubmission: client.replaySubmission, runCheck: client.runCheck,
  ...actions,
}
