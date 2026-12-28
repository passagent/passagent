// Open pages hear of every event as it is read from the chain. Server-sent events, one ChainEvent per message, `id` is the place to go on from.
import type { ServerResponse } from 'node:http'
import type { Address, ChainEvent, EventFilter } from 'escrow-sdk/types'
import { eventsAfter, jobOf, matches, subOf, subsOf } from 'escrow-sdk/view'
import type { Indexer } from './indexer.ts'
import type { Launch, Launched } from './launch.ts'

const PING_MS = 20_000, AGAIN = 1000, MOST = 4000, PER_ADDRESS = 24
interface Ear { res: ServerResponse; filter: EventFilter; who: string }
export class Streams {
  index: Indexer; launch: Launch; per: number
  open = new Set<Ear>(); timer: ReturnType<typeof setInterval>
  constructor(index: Indexer, launch: Launch, factor = 1) {
    this.index = index; this.launch = launch; this.per = PER_ADDRESS * factor
    index.heard.add((e) => { for (const x of this.open) if (this.wants(x.filter, e)) this.send(x, this.line(e)) })
    launch.onLaunch((l) => { for (const x of this.open) this.send(x, this.news(l)) })
    this.timer = setInterval(() => { for (const x of this.open) this.send(x, ': still here\n\n') }, PING_MS); this.timer.unref()
  }
  line(e: ChainEvent) { return `${e.id ? `id: ${e.id}\n` : ''}data: ${JSON.stringify(e)}\n\n` }
  news(l: Launched) { return `event: launch\ndata: ${JSON.stringify({ tokenMint: l.tokenMint, xUrl: l.xUrl })}\n\n` }
  /** An event of type `clock` says that time alone changed what is due for a job. It goes to everybody who watches that job or somebody in it, whatever types they asked for. */
  wants(f: EventFilter, e: ChainEvent) {
    if (e.type !== 'clock') return matches(f, e)
    const w = this.index.world, in_ = (a: Address) => !!e.job && (jobOf(w, e.job)?.account.poster === a || subsOf(w, e.job).some((s) => subOf(w, s)?.account.worker === a))
    return (!f.job || f.job === e.job) && (!f.address || in_(f.address)) && (!f.submission || (!!e.job && subsOf(w, e.job).includes(f.submission)))
  }
  /** Somebody who does not read is let go, so that nothing piles up here. */
  send(x: Ear, text: string) { if (x.res.writableLength > 1_000_000) { this.open.delete(x); x.res.destroy(); return } x.res.write(text) }
  room(who: string) { let n = 0; for (const x of this.open) if (x.who === who) n++; return n < this.per && this.open.size < MOST }
  add(res: ServerResponse, who: string, filter: EventFilter, after: string | null) {
    const ear: Ear = { res, who, filter }
    res.write('retry: 2000\n\n')
    if (after) for (const e of eventsAfter(this.index.world, after, filter, AGAIN)) res.write(this.line(e))
    // Whoever comes back after a gap may have missed the launch.
    const l = this.launch.view(); if (l.launched) res.write(this.news(l))
    this.open.add(ear); res.on('close', () => this.open.delete(ear))
  }
  /** Ends every stream. The pages connect again by themselves, to the server that is there then. */
  close() { clearInterval(this.timer); for (const x of this.open) x.res.end(); this.open.clear() }
}
