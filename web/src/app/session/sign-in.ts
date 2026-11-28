/** How a sign-in came back, from the `signin` parameter the server adds on failure. */
export type SignInOutcome = 'cancelled' | 'failed'

const PARAM = 'signin'

export function signInOutcome(search: string): SignInOutcome | null {
  const outcome = new URLSearchParams(search).get(PARAM)
  return outcome === 'cancelled' || outcome === 'failed' ? outcome : null
}

/** The query without the `signin` parameter, `?` included when anything is left. */
export function withoutOutcome(search: string): string {
  const params = new URLSearchParams(search)
  params.delete(PARAM)
  const rest = params.toString()
  return rest ? `?${rest}` : ''
}

interface Place {
  pathname: string
  search: string
  hash: string
}

/** Signs in with GitHub, then comes back to this very page, selection (hash) included. */
export function signInHref({ pathname, search, hash }: Place): string {
  const back = `${pathname}${withoutOutcome(search)}${hash}`
  return `/api/auth/github?return_to=${encodeURIComponent(back)}`
}
