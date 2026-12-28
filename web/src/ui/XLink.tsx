/** The X logo with a link to the project's account. The address comes from the server and is null until the token is out, so until then there is nothing here. */
import { CONFIG } from '../config'
import { useProtocol } from '../adapter'

export function XLink({ className, size = 17 }: { className?: string; size?: number }) {
  const url = useProtocol()?.xUrl
  if (!url || !/^https:\/\//.test(url)) return null
  return <a className={className} href={url} target="_blank" rel="noreferrer" aria-label={`${CONFIG.name} on X`}><svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.24 2.25h3.31l-7.23 8.26 8.5 11.24h-6.66l-5.21-6.82-5.97 6.82H1.68l7.73-8.84L1.25 2.25h6.83l4.71 6.23zm-1.16 17.52h1.83L7.08 4.13H5.12z" /></svg></a>
}
