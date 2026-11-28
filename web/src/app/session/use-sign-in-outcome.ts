import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useToast } from '../../ui/feedback/use-toast'
import { signInOutcome, withoutOutcome } from './sign-in'

const TEXT = {
  cancelled: {
    title: 'Sign-in was cancelled',
    body: 'Nothing changed. You can still explore every city.',
  },
  failed: {
    title: 'GitHub sign-in failed',
    body: 'GitHub didn’t confirm your account. Try again, or check github.com is reachable.',
  },
}

/** Back from GitHub after a failed sign-in: says how it went, then cleans the address. */
export function useSignInOutcome() {
  const location = useLocation()
  const navigate = useNavigate()
  const toast = useToast()
  const told = useRef<string | null>(null)

  useEffect(() => {
    const outcome = signInOutcome(location.search)
    if (!outcome || told.current === location.key) {
      return
    }
    told.current = location.key
    toast.show({ tone: outcome === 'cancelled' ? 'info' : 'error', ...TEXT[outcome] })
    void navigate(
      { pathname: location.pathname, search: withoutOutcome(location.search), hash: location.hash },
      { replace: true },
    )
  }, [location, navigate, toast])
}
