/** Where the opening stands. DESIGN.md section 4.8: beta, then the lock, or the orderly end. Everything here comes from the chain. */
import { useProtocol } from '../adapter'
import type { Address, ProtocolInfo } from '../adapter/types'
import { fromBase } from './amount'

/** soon: not on the chain yet. beta: the programs can still be changed. closing: no new jobs, open ones go on. ended: the programs were closed. locked: nobody can change them. */
export type Stage = 'soon' | 'beta' | 'closing' | 'ended' | 'locked'
export const stageOf = ({ core }: Pick<ProtocolInfo, 'core'>): Stage => (core.closedAt ? (core.live ? 'closing' : 'ended') : !core.live ? 'soon' : core.upgradeAuthority ? 'beta' : 'locked')
export const useStage = (): Stage | null => { const p = useProtocol(); return p ? stageOf(p) : null }

/** The most one job may hold, as a text like "1 SOL or 100 USDC". Null when there is no limit. */
export const capText = (p: ProtocolInfo | null | undefined): string | null => p?.params.maxRewards.map((m) => `${fromBase(m.amount, m.mint.info?.decimals ?? 0)}\u00a0${m.mint.info?.symbol ?? m.mint.id}`).join(' or ') || null
export const capOf = (p: ProtocolInfo | null | undefined, mint: Address): string | null => p?.params.maxRewards.find((m) => m.mint.id === mint)?.amount ?? null
