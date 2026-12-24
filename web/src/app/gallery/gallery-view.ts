import { useState } from 'react'
import type { GallerySort } from './gallery-api'

interface GalleryView {
  sort: GallerySort
  // As typed.
  text: string
}

// Outside React: a city opened from the gallery takes the home page away, and Back brings it
// back as it was, until the tab reloads.
let kept: GalleryView = { sort: 'popular', text: '' }

/** The gallery's sort and filter, as they were left. */
export function useGalleryView(): [GalleryView, (change: Partial<GalleryView>) => void] {
  const [view, setView] = useState(kept)
  return [
    view,
    (change) => {
      kept = { ...kept, ...change }
      setView(kept)
    },
  ]
}
