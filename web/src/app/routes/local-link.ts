/** Where a click on a link leads, when the site's router should take it rather than the browser. */
export function localDestination(href: string, here: URL): string | null {
  let url: URL
  try {
    url = new URL(href, here)
  } catch {
    return null
  }
  if (
    url.origin !== here.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/dev/')
  ) {
    return null
  }
  // A link to a spot of the same page (the city's selection) stays the browser's: the screen
  // listens to the hash itself. The same page without a hash (the logo on the home page) is the
  // router's, which does not reload it; so are the sections of the home page (the gallery), which
  // the router scrolls to and the page gives the focus to.
  if (
    url.pathname !== '/' &&
    url.pathname === here.pathname &&
    url.search === here.search &&
    url.hash !== ''
  ) {
    return null
  }
  return `${url.pathname}${url.search}${url.hash}`
}
