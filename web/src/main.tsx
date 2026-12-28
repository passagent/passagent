import { StrictMode, Suspense, lazy } from 'react'
import { createRoot } from 'react-dom/client'
import { Outlet, ScrollRestoration, createBrowserRouter, createMemoryRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { MotionGlobalConfig } from 'motion/react'
import './styles/base.css'
import './transition/nav'
import { Doors } from './opening/Doors'
import Landing from './pages/landing/Landing'
import { Broken } from './ui/Guard'
import { Toasts } from './ui/toast'

// a visitor who asked the system for less motion gets the end of every animation at once
const calm = matchMedia('(prefers-reduced-motion: reduce)'), hush = () => { MotionGlobalConfig.skipAnimations = calm.matches }
hush(); calm.addEventListener('change', hush)

/** The first page of a visit has the key 'default' whatever its address is, so the address is used there. Otherwise a new page opens where an old one was left. */
const placeKey = (l: { key: string; pathname: string; search: string; hash: string }) => (l.key === 'default' ? l.pathname + l.search + l.hash : l.key)
function Root() { return <><Suspense><Outlet /></Suspense><ScrollRestoration getKey={placeKey} /><Doors /><Toasts /></> }
const Shell = lazy(() => import('./pages/app/Shell'))
// `npm run build:preview` makes a copy that can be opened from any folder: it keeps its place in memory instead of the address bar
const router = (import.meta.env.MODE === 'preview' ? createMemoryRouter : createBrowserRouter)([{ element: <Root />, errorElement: <Broken />, children: [{ path: '/', element: <Landing /> }, { path: '*', element: <Shell /> }] }])
createRoot(document.getElementById('root')!).render(<StrictMode><RouterProvider router={router} /></StrictMode>)
