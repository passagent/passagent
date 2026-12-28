import type { MintInfo, Money, Ref } from '../adapter/types'
import { fromBase } from '../lib/amount'
import { short } from '../wallet/store'

const unit = (m: Ref<MintInfo>) => (m.known ? m.info.symbol : short(m.id))
/** The big number on a card. A token this site has never seen keeps its raw amount and its address. */
export const MoneyBig = ({ m }: { m: Money }) => <span className="money num">{fromBase(m.amount, m.mint.known ? m.mint.info.decimals : 0, 4)}<small>{unit(m.mint)}</small></span>
export const MoneyText = ({ m, places = 6 }: { m: Money; places?: number }) => <span className="num nowrap">{fromBase(m.amount, m.mint.known ? m.mint.info.decimals : 0, places)} {unit(m.mint)}</span>
const NATIVE: MintInfo = { id: '11111111111111111111111111111111', symbol: 'SOL', name: 'Solana', decimals: 9, program: 'native', listed: true, extensions: [], accepted: true, refusedBecause: null, canFreeze: false }
/** Fields the interface gives in lamports. */
export const inSol = (amount: string): Money => ({ mint: { id: NATIVE.id, known: true, info: NATIVE }, amount })
