import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useToast } from '../../ui/feedback/use-toast'
import { readSession, type Session } from './session'

export const SESSION_KEY = ['session'] as const

const TEXT = {
  signedOut: 'Signed out',
  seeYou: (login: string) => `See you soon, ${login}.`,
  signOutFailed: 'Couldn’t sign you out',
  tryAgain: 'You’re still signed in. Try again in a moment.',
}

async function fetchSession(): Promise<Session | null> {
  const response = await fetch('/api/me', { headers: { Accept: 'application/json' } })
  if (response.status === 401) {
    return null
  }
  if (!response.ok) {
    throw new Error(`/api/me answered ${response.status}`)
  }
  return readSession(await response.json())
}

/**
 * Who is signed in, or null. Any failure reads as signed out, silently: looking at a city never
 * depends on the session.
 */
export function useSession(): Session | null {
  return useSessionState() ?? null
}

/** The same, but `undefined` until the server has answered once: a page can wait for it. */
export function useSessionState(): Session | null | undefined {
  const { data, isError } = useQuery({
    queryKey: SESSION_KEY,
    queryFn: fetchSession,
    staleTime: 60_000,
    retry: false,
    // Offline, fail at once (signed out) rather than wait: a page may be waiting for the answer.
    networkMode: 'always',
  })
  return isError ? (data ?? null) : data
}

/** Ends the session of `login`, then says so. */
export function useSignOut(): (login: string) => void {
  const client = useQueryClient()
  const toast = useToast()
  const { mutate } = useMutation({
    mutationFn: async (_login: string) => {
      const response = await fetch('/api/auth/signout', { method: 'POST' })
      if (!response.ok) {
        throw new Error(`sign-out answered ${response.status}`)
      }
    },
    onSuccess: async (_, login) => {
      // A /api/me already on its way would bring the ended session back.
      await client.cancelQueries({ queryKey: SESSION_KEY })
      client.setQueryData(SESSION_KEY, null)
      toast.show({ tone: 'success', title: TEXT.signedOut, body: TEXT.seeYou(login) })
      // The avatar that had the focus is gone: the Sign in button that replaces it takes it.
      requestAnimationFrame(() => {
        if (document.activeElement === document.body || !document.activeElement) {
          document.querySelector<HTMLElement>('[data-sign-in]')?.focus()
        }
      })
    },
    onError: () => toast.show({ tone: 'error', title: TEXT.signOutFailed, body: TEXT.tryAgain }),
  })
  return useCallback((login: string) => mutate(login), [mutate])
}
