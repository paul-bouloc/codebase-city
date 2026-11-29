import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useToast } from '../../ui/feedback/use-toast'
import { readSession, type Session } from './session'

export const SESSION_KEY = ['session'] as const

/** What the admin read: it belongs to the session and ends with it, wherever it ends. */
export const ADMIN_KEY = ['admin'] as const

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

function useSessionQuery() {
  return useQuery({
    queryKey: SESSION_KEY,
    queryFn: fetchSession,
    staleTime: 60_000,
    retry: false,
    // Offline, fail at once (signed out) rather than wait: a page may be waiting for the answer.
    networkMode: 'always',
  })
}

/** The same, but `undefined` until the server has answered once: a page can wait for it. */
export function useSessionState(): Session | null | undefined {
  const { data, isError } = useSessionQuery()
  return isError ? (data ?? null) : data
}

export type SessionAnswer =
  | { kind: 'loading' }
  // The server could not tell: neither signed in nor signed out.
  | { kind: 'failed'; retry: () => void; retrying: boolean }
  | { kind: 'signed-out' }
  | { kind: 'signed-in'; session: Session }

/** For a page that is only about the session: a failure is not taken for signed out. */
export function useSessionAnswer(): SessionAnswer {
  const { data, isError, isFetching, refetch } = useSessionQuery()
  if (data) {
    return { kind: 'signed-in', session: data }
  }
  if (data === null) {
    return { kind: 'signed-out' }
  }
  if (isError) {
    return { kind: 'failed', retry: () => void refetch(), retrying: isFetching }
  }
  return { kind: 'loading' }
}

/** Drops any session read on its way: what it answers is out of date. */
export function useStopSessionReads(): () => Promise<void> {
  const client = useQueryClient()
  return useCallback(() => client.cancelQueries({ queryKey: SESSION_KEY }), [client])
}

/**
 * The session is over (account deleted, sign-out): the header says so at once, and nothing the
 * admin read stays to be shown again.
 */
export async function forgetSession(client: QueryClient): Promise<void> {
  // A /api/me already on its way would bring the ended session back.
  await client.cancelQueries({ queryKey: SESSION_KEY })
  client.setQueryData(SESSION_KEY, null)
  client.removeQueries({ queryKey: ADMIN_KEY })
}

export function useForgetSession(): () => Promise<void> {
  const client = useQueryClient()
  return useCallback(() => forgetSession(client), [client])
}

/** Ends the session of `login`, then says so, then calls `onSignedOut` if given. */
export function useSignOut(): (login: string, onSignedOut?: () => void) => void {
  const forget = useForgetSession()
  const toast = useToast()
  const { mutate } = useMutation({
    mutationFn: async (_login: string) => {
      const response = await fetch('/api/auth/signout', { method: 'POST' })
      if (!response.ok) {
        throw new Error(`sign-out answered ${response.status}`)
      }
    },
    onSuccess: async (_, login) => {
      await forget()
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
  return useCallback(
    (login: string, onSignedOut?: () => void) =>
      mutate(login, onSignedOut ? { onSuccess: onSignedOut } : undefined),
    [mutate],
  )
}
