/** Catches a screen that fails while drawing, so one broken screen never takes the site down. */
import { Component, type ReactNode } from 'react'

export function Broken() {
  return <section className="blank" role="alert"><h1>This screen stopped</h1><p>Nothing was sent. Load the page again, and what is on chain will be there.</p><button className="btn btn-main" onClick={() => location.reload()}>Load it again</button></section>
}
export class Guard extends Component<{ children: ReactNode; /** a new place gets a new chance */ at: string }, { bad: string | null }> {
  state = { bad: null as string | null }
  static getDerivedStateFromError() { return { bad: '' } }
  static getDerivedStateFromProps(p: { at: string }, s: { bad: string | null }) { return s.bad === '' ? { bad: p.at } : s.bad !== null && s.bad !== p.at ? { bad: null } : null }
  render() { return this.state.bad !== null ? <Broken /> : this.props.children }
}
