import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter/index.css'
import './style.css'
import { DemoPage } from './Demo'

const LivePage = lazy(() => import('./Live').then((m) => ({ default: m.LivePage })))
const live = /^\/(app|join\/|open\/)/.test(location.pathname)
createRoot(document.getElementById('root')!).render(<StrictMode><Suspense>{live ? <LivePage /> : <DemoPage />}</Suspense></StrictMode>)
