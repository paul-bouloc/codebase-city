import { useState } from 'react'
import type { GallerySort } from './gallery-api'

interface GalleryView {
  sort: GallerySort
  // As typed.
  text: string
}

const FIRST: GalleryView = { sort: 'popular', text: '' }

// Outside React: a city opened from the gallery takes the home page away, and Back brings it back
// as it was, until the tab reloads.
let kept = FIRST
let opened: string | null = null

export function keepGalleryView(change: Partial<GalleryView>) {
  kept = { ...kept, ...change }
}

/**
 * The gallery's sort and filter: as they were left when `returning` to the page, the first ones
 * for who comes by a link.
 */
export function useGalleryView(
  returning: boolean,
): [GalleryView, (change: Partial<GalleryView>) => void] {
  const [view, setView] = useState(() => {
    if (!returning) {
      kept = FIRST
    }
    return kept
  })
  return [
    view,
    (change) => {
      keepGalleryView(change)
      setView(kept)
    },
  ]
}

/** Remembers the card that takes the visitor away. */
export function leaveByCard(repo: string) {
  opened = repo
}

/** Gives the focus back to the card that took the visitor away, once. */
export function returnToCard() {
  if (opened) {
    document.querySelector<HTMLElement>(`#gallery a[href="/${opened}"]`)?.focus({
      preventScroll: true,
    })
  }
  opened = null
}
