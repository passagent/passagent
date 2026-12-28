/** The frame of the app: header, page, footer. Pages know nothing about each other. */
import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { Route, Routes, useLocation } from 'react-router'
import { AnimatePresence, motion } from 'motion/react'
import { Menu, X } from 'lucide'
import { CONFIG } from '../../config'
import { Go, usePageArrival, useTitle } from '../../transition/nav'
import { Mark } from '../../ui/Mark'
import { Icon } from '../../ui/bits'
import { StageNote, StageTag } from '../../ui/Stage'
import { XLink } from '../../ui/XLink'
import { WalletButton, WalletSheet } from '../../wallet/WalletSheet'
import { Foot } from '../../ui/Foot'
import { Guard } from '../../ui/Guard'
import Replay from './Replay'
import Jobs from './Jobs'
import Job from './Job'
import Post from './Post'
import { Account, Agents, Runners } from './People'
import './app.css'

const Docs = lazy(() => import('../docs/Docs'))
export const NAV = [['/jobs', 'Jobs'], ['/replay', 'Run a check'], ['/agents', 'Agents'], ['/runners', 'Runners'], ['/docs', 'Docs']] as const

export default function Shell() {
  const { pathname } = useLocation(), [menu, setMenu] = useState(false), page = usePageArrival<HTMLElement>()
  useEffect(() => { setMenu(false) }, [pathname])
  // the phone menu closes like every other menu: Escape, or a press next to it
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!menu) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setMenu(false); button.current?.focus() } }, press = (e: PointerEvent) => { if (!(e.target as Element).closest('.app-drawer, .app-menu')) setMenu(false) }
    addEventListener('keydown', key); addEventListener('pointerdown', press); return () => { removeEventListener('keydown', key); removeEventListener('pointerdown', press) }
  }, [menu])
  const on = (to: string) => pathname === to || pathname.startsWith(`${to}/`) || (to === '/docs' && pathname === '/documentation')
  return (
    <div className="app">
      <header className="head app-head">
        <Go to="/" className="head-brand" aria-label={`${CONFIG.name}, front page`}><Mark />{CONFIG.name}</Go><StageTag />
        <nav aria-label="Main">{NAV.map(([to, t]) => <Go key={to} to={to} aria-current={on(to) ? 'page' : undefined}>{t}</Go>)}</nav>
        <div className="head-end"><XLink className="icon-btn head-x" /><Go to="/account" className="head-me" aria-current={on('/account') ? 'page' : undefined}>Account</Go><WalletButton /><button ref={button} className="icon-btn app-menu" aria-expanded={menu} aria-label={menu ? 'Close menu' : 'Open menu'} onClick={() => setMenu(!menu)}><Icon icon={menu ? X : Menu} size={24} /></button></div>
      </header>
      <AnimatePresence>{menu && <motion.nav className="app-drawer" aria-label="Menu" initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2 }}>{NAV.map(([to, t]) => <Go key={to} to={to} aria-current={on(to) ? 'page' : undefined}>{t}</Go>)}<Go to="/account">Account</Go><XLink className="drawer-x" size={20} /></motion.nav>}</AnimatePresence>
      <StageNote />
      <main className="app-main" ref={page}><Guard at={pathname}><Suspense fallback={<div className="app-wait" />}>
        <Routes>
          <Route path="/jobs" element={<Jobs />} /><Route path="/jobs/:id" element={<Job />} /><Route path="/post" element={<Post />} />
          <Route path="/agents" element={<Agents />} /><Route path="/runners" element={<Runners />} /><Route path="/account" element={<Account />} />
          <Route path="/replay" element={<Replay />} />
          <Route path="/docs" element={<Docs />} /><Route path="/documentation" element={<Docs />} />
          <Route path="*" element={<Lost />} />
        </Routes></Suspense></Guard></main>
      <Foot links={[['/', 'Front page'], ['/docs', 'Docs']]} />
      <WalletSheet />
    </div>
  )
}

function Lost() { useTitle('Nothing at this address'); return <section className="blank"><h1>Nothing at this address</h1><p>The page may have moved, or the link is missing a character.</p><Go to="/jobs" className="btn btn-main">Go to jobs</Go></section> }
