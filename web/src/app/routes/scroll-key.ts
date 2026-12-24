import type { Location } from 'react-router'

// The key of a page the router did not open itself, whatever its address.
const FIRST_KEY = 'default'

/**
 * What a scroll position is kept under. Pages loaded one after the other in a tab all have the
 * same first key: they are told apart by their address, or the second would open where the first
 * was left.
 */
export function scrollKey({ key, pathname, search, hash }: Location): string {
  return key === FIRST_KEY ? `${pathname}${search}${hash}` : key
}
