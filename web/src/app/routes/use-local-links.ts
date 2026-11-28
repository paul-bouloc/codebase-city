import { useEffect } from 'react'
import { useNavigate } from 'react-router'
import { localDestination } from './local-link'

/**
 * Plain links to the site's own pages (the logo, Back to the home page) change page without
 * reloading it: the components stay free of the router, and the session stays in memory.
 */
export function useLocalLinks() {
  const navigate = useNavigate()
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      ) {
        return
      }
      // An SVG link has no string `href`: left to the browser.
      const link = event.target.closest('a')
      if (!(link instanceof HTMLAnchorElement) || link.target || link.hasAttribute('download')) {
        return
      }
      const destination = localDestination(link.href, new URL(window.location.href))
      if (destination) {
        event.preventDefault()
        // The page already shown: no second entry in the history.
        const { pathname, search, hash } = window.location
        void navigate(destination, { replace: destination === `${pathname}${search}${hash}` })
      }
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [navigate])
}
