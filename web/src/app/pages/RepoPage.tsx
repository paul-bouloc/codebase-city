import { useQuery } from '@tanstack/react-query'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router'
import type { CityAccount } from '../../screen/CityTopBar'
import { useToast } from '../../ui/feedback/use-toast'
import { BuildPage } from '../build/BuildPage'
import { CityLoadCard } from '../city/CityLoadCard'
import { cityAccount } from '../city/city-account'
import { cityAtQuery, cityQuery } from '../city/city-request'
import { fullName, type RepoName, repoName } from '../routes/repo-name'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import { signInHref } from '../session/sign-in'
import { useSession, useSignOut } from '../session/use-session'
import { NotFoundPage } from './NotFoundPage'

// The city screen and three.js are most of the code: only a city loads them, once it is known to
// exist. A repository without one (the Build page) never downloads them.
const CityScreen = lazy(async () => ({
  default: (await import('../../screen/CityScreen')).CityScreen,
}))

const TEXT = {
  versionGone: 'This version is no longer available, showing the latest.',
}

/** What the page is told when it is sent to the latest city by a link to a commit gone. */
interface GoneState {
  versionGone: true
}

/**
 * `/{owner}/{repo}`: the city once built, the Build page before. `/{owner}/{repo}/at/{sha}`: the
 * city of that commit, or the latest one with a message once the commit is no longer kept. A name
 * GitHub would refuse is a 404.
 */
export function RepoPage() {
  const { owner, repo, sha } = useParams()
  const name = repoName(owner, repo)
  if (!name) {
    return <NotFoundPage />
  }
  // Another repository is another screen, from scratch; so is another commit.
  return <RepoCity key={`${fullName(name)}@${sha ?? ''}`} name={name} sha={sha ?? null} />
}

function RepoCity({ name, sha }: { name: RepoName; sha: string | null }) {
  const full = fullName(name)
  usePageTitle(pageTitle(full))
  const focusRef = usePageFocus<HTMLDivElement>()
  const options = {
    retry: 1,
    // Offline, fail at once (the error card and Try again) rather than wait for the network.
    networkMode: 'always',
  } as const
  const latest = useQuery({ ...cityQuery(name), ...options, enabled: sha === null })
  const pinned = useQuery({ ...cityAtQuery(name, sha ?? ''), ...options, enabled: sha !== null })
  const city = sha === null ? latest : pinned
  const account = useCityAccount()
  const { refetch } = latest
  const reloadCity = useCallback(() => void refetch(), [refetch])
  useVersionGone(name, pinned.data?.kind === 'gone', latest.data?.kind)

  const loading = (
    <CityLoadCard
      repo={full}
      failed={city.isError && !city.isFetching}
      onRetry={() => void city.refetch()}
      cardRef={focusRef}
    />
  )
  if (city.data?.kind === 'city') {
    return (
      <Suspense fallback={loading}>
        <CityHeading repo={full} />
        <CityScreen
          result={city.data.result}
          homeHref="/"
          account={account}
          // The screen writes its selection in the hash behind the router: read the address itself.
          onSignIn={() => window.location.assign(signInHref(window.location))}
        />
      </Suspense>
    )
  }
  if (latest.data?.kind === 'none') {
    return <BuildPage name={name} onCityBuilt={reloadCity} />
  }
  return loading
}

/**
 * The page's heading, for screen readers. When the city takes the place of its loading card, the
 * card's focus is lost: it comes here. The screen may take it next (the first tour's panel).
 */
function CityHeading({ repo }: { repo: string }) {
  const ref = useRef<HTMLHeadingElement>(null)
  // Read once: going back through the city's own history entries is no arrival.
  const arrived = useRef(useLocation().key !== 'default')
  useEffect(() => {
    const lost = document.activeElement === null || document.activeElement === document.body
    if (arrived.current && lost) {
      ref.current?.focus({ preventScroll: true })
    }
  }, [])
  return (
    <h1 ref={ref} tabIndex={-1} className="visually-hidden">
      {repo}
    </h1>
  )
}

/**
 * A link to a commit no longer kept goes on to the latest city, in place: the link copied from
 * there is then right. The selection and the camera go along. The message comes once that city
 * is there; a repository left without one shows its Build page, without it.
 */
function useVersionGone(
  { owner, repo }: RepoName,
  gone: boolean,
  latest: 'city' | 'none' | undefined,
) {
  const navigate = useNavigate()
  const toast = useToast()
  const state: unknown = useLocation().state
  const told = useRef(false)
  useEffect(() => {
    if (gone) {
      const pathname = `/${owner}/${repo}`
      const versionGone: GoneState = { versionGone: true }
      navigate({ pathname, hash: window.location.hash }, { replace: true, state: versionGone })
    }
  }, [gone, owner, repo, navigate])
  const sentHere = typeof state === 'object' && state !== null && 'versionGone' in state
  useEffect(() => {
    if (!sentHere || latest === undefined || told.current) {
      return
    }
    told.current = true
    if (latest === 'city') {
      toast.show({ tone: 'info', title: TEXT.versionGone })
    }
    // Said once, or never for the Build page: not after a reload, which keeps the history entry's
    // state, nor once a city is built there.
    window.history.replaceState({ ...window.history.state, usr: null }, '')
  }, [sentHere, latest, toast])
}

function useCityAccount(): CityAccount | null {
  const session = useSession()
  const signOut = useSignOut()
  return useMemo(() => session && cityAccount(session, signOut), [session, signOut])
}
