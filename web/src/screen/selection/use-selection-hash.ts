import { useEffect, useRef } from 'react'
import type { CityEngine } from '../../city/engine/city-engine'
import {
  fragmentOf,
  hashOf,
  type ScreenSelection,
  type SharedCamera,
  selectionOfHash,
} from './selection-hash'

export interface FragmentListeners {
  /** Whether the city holds what a fragment names. */
  isKnown: (selection: ScreenSelection) => boolean
  /** A fragment names a path the city does not hold: it opens without a selection. */
  onMissing: (path: string) => void
  /** The link the city opened with carries a camera. */
  onCamera: (camera: SharedCamera) => void
}

/**
 * Keeps the selection in the fragment: read once the city is there (again for a new result, which
 * makes a new `choose`) and on Back or Forward; each new selection gets its own history entry.
 * The camera of a shared link is read on arrival only, then dropped from the address, as is a
 * path the city does not hold.
 */
export function useSelectionHash(
  engine: CityEngine | null,
  selection: ScreenSelection | null,
  choose: (next: ScreenSelection | null) => void,
  listeners: FragmentListeners,
): void {
  const hashRead = useRef(false)
  const latest = useRef(listeners)
  latest.current = listeners
  useEffect(() => {
    if (!engine) {
      return
    }
    const apply = (arrival: boolean) => {
      const { isKnown, onMissing, onCamera } = latest.current
      const named = fragmentOf(window.location.hash)
      const missing = named.selection !== null && !isKnown(named.selection)
      const shown = missing ? null : named.selection
      if (missing && named.selection) {
        onMissing(named.selection.path)
      }
      choose(shown)
      const camera = arrival ? named.camera : null
      if (camera) {
        onCamera(camera)
      }
      if (missing || camera) {
        // In place, with the router's state: neither the camera nor a missing path is a step back.
        const { pathname, search } = window.location
        window.history.replaceState(
          window.history.state,
          '',
          hashOf(shown) || `${pathname}${search}`,
        )
      }
    }
    apply(true)
    hashRead.current = true
    const again = () => apply(false)
    window.addEventListener('popstate', again)
    window.addEventListener('hashchange', again)
    return () => {
      window.removeEventListener('popstate', again)
      window.removeEventListener('hashchange', again)
    }
  }, [engine, choose])

  useEffect(() => {
    if (!hashRead.current) {
      return
    }
    // The same selection spelt another way (`@` left unescaped) is no new entry.
    const current = selectionOfHash(window.location.hash)
    if (current?.kind !== selection?.kind || current?.path !== selection?.path) {
      const { pathname, search } = window.location
      window.history.pushState(null, '', hashOf(selection) || `${pathname}${search}`)
    }
  }, [selection])
}
