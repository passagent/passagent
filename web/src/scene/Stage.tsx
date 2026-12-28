/** The one canvas behind the landing page. Chapters only say what the sand forms and where the plate stands. */
import { useEffect, useRef, useState } from 'react'
import type { SandScene, Shape, View } from './SandScene'
import { reducedMotion } from '../lib/env'

export function useStage(first: View) {
  const canvas = useRef<HTMLCanvasElement>(null), scene = useRef<SandScene | null>(null)
  const pending = useRef<{ shape: Shape; pass: boolean } | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'none'>('loading')
  useEffect(() => {
    let dead = false
    void import('./SandScene').then(({ SandScene }) => {
      if (dead || !canvas.current) return
      try {
        const s = new SandScene(canvas.current, first, reducedMotion())
        s.onFirstFrame = () => setState('ready')
        scene.current = s
        if (pending.current) void s.ring(pending.current.shape, pending.current.pass)
      } catch { setState('none') }
    }).catch(() => setState('none'))
    return () => { dead = true; scene.current?.dispose(); scene.current = null }
  }, []) // eslint-disable-line
  return {
    canvas, scene, state,
    ring(shape: Shape, pass = true, hit?: [number, number]) { pending.current = { shape, pass }; void scene.current?.ring(shape, pass, hit) },
    view(v: View) { scene.current?.setView(v) },
  }
}
