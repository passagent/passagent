/** The footer of every page: links and, once there is a token, its address and the X account. Both come from the server in the same answer. */
import { CONFIG } from '../config'
import { useProtocol } from '../adapter'
import { Go } from '../transition/nav'
import { short } from '../wallet/store'
import { CopyLine } from './Copy'
import { XLink } from './XLink'

export function Foot({ links }: { links: readonly (readonly [to: string, text: string])[] }) {
  const mint = useProtocol()?.tokenMint
  return <footer className="foot"><span>{CONFIG.name}</span>{mint && <CopyLine text={mint} show={`$${CONFIG.symbol} ${short(mint, 6)}`} />}
    <div className="foot-links">{links.map(([to, t]) => <Go key={to} to={to}>{t}</Go>)}{CONFIG.repoUrl && <a href={CONFIG.repoUrl} target="_blank" rel="noreferrer">Source</a>}<XLink className="foot-x" size={18} /></div></footer>
}
