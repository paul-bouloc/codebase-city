import { useState } from 'react'

/** A page of results, and the search it was a page of. */
export interface SearchPage {
  search: string
  page: number
}

/** The page to show for `search`: the one asked for, or the first once the search changed. */
export function pageFor(paging: SearchPage, search: string): number {
  return paging.search === search ? paging.page : 1
}

/**
 * The page of a table whose search settles after typing pauses. A page turned while the search
 * is still settling belongs to the old one: the new search starts at its first page.
 */
export function useSearchPage(search: string): [number, (page: number) => void] {
  const [paging, setPaging] = useState<SearchPage>({ search, page: 1 })
  return [pageFor(paging, search), (page) => setPaging({ search, page })]
}
