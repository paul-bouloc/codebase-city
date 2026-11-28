import { type RefObject, useEffect, useRef } from 'react'
import { useLocation } from 'react-router'

const SITE = 'Codebase City'

export function pageTitle(page?: string): string {
  return page ? `${page} · ${SITE}` : SITE
}

/** The tab names the page. */
export function usePageTitle(title: string) {
  useEffect(() => {
    document.title = title
  }, [title])
}

/**
 * After a change of page within the site, the focus goes to the new page's heading, so a screen
 * reader starts there. Not on the first load: the browser starts at the top already.
 */
export function usePageFocus<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null)
  const { key } = useLocation()
  useEffect(() => {
    if (key !== 'default') {
      ref.current?.focus({ preventScroll: true })
    }
  }, [key])
  return ref
}
