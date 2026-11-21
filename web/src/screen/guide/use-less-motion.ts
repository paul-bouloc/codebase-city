import { useSyncExternalStore } from 'react'

const LESS_MOTION = '(prefers-reduced-motion: reduce)'

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia(LESS_MOTION)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

const lessMotion = () => window.matchMedia(LESS_MOTION).matches

/** Whether the user asks for less motion, kept up to date when the setting changes. */
export function useLessMotion(): boolean {
  return useSyncExternalStore(subscribe, lessMotion)
}
