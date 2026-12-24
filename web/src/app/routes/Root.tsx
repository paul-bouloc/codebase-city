import { Outlet, ScrollRestoration } from 'react-router'
import { useSignInOutcome } from '../session/use-sign-in-outcome'
import { scrollKey } from './scroll-key'
import { useLocalLinks } from './use-local-links'

// Around every page: in-place links, the sign-in outcome, the scroll back to the top.
export function Root() {
  useLocalLinks()
  useSignInOutcome()
  return (
    <>
      <ScrollRestoration getKey={scrollKey} />
      <Outlet />
    </>
  )
}
