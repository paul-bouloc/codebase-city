import { useQuery } from '@tanstack/react-query'
import { lazy, Suspense, useEffect, useMemo, useRef } from 'react'
import { useLocation, useParams } from 'react-router'
import type { CityAccount } from '../../screen/CityTopBar'
import { LinkButton } from '../../ui/actions/LinkButton'
import { EmptyState } from '../../ui/feedback/EmptyState'
import { CityLoadCard } from '../city/CityLoadCard'
import { fetchCity } from '../city/city-request'
import { fullName, type RepoName, repoName } from '../routes/repo-name'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import { quotaLine } from '../session/session'
import { signInHref } from '../session/sign-in'
import { useSession, useSignOut } from '../session/use-session'
import { SiteLayout } from '../site/SiteLayout'
import { NotFoundPage } from './NotFoundPage'
import styles from './RepoPage.module.css'

// The city screen and three.js are most of the code: only this page loads them, while the city
// itself downloads.
const loadCityScreen = () => import('../../screen/CityScreen')
const CityScreen = lazy(async () => ({ default: (await loadCityScreen()).CityScreen }))

const TEXT = {
  noCity: (repo: string) => `No city for ${repo} yet.`,
  noCityBody: 'Nobody has built this city yet.',
  home: 'Back to the home page',
}

/** `/{owner}/{repo}`: the city once built. A name GitHub would refuse is a 404. */
export function RepoPage() {
  const { owner, repo } = useParams()
  const name = repoName(owner, repo)
  if (!name) {
    return <NotFoundPage />
  }
  // Another repository is another screen, from scratch.
  return <RepoCity key={fullName(name)} name={name} />
}

function RepoCity({ name }: { name: RepoName }) {
  const full = fullName(name)
  usePageTitle(pageTitle(full))
  const focusRef = usePageFocus<HTMLDivElement>()
  const city = useQuery({
    queryKey: ['city', name.owner, name.repo],
    queryFn: ({ signal }) => fetchCity(name, signal),
    // A city never changes under the screen; leaving it frees its memory.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: 1,
    // Offline, fail at once (the error card and Try again) rather than wait for the network.
    networkMode: 'always',
  })
  const account = useCityAccount()
  useEffect(() => {
    // A failure shows when the screen itself is needed, on the route's error page.
    loadCityScreen().catch(() => {})
  }, [])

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
  if (city.data?.kind === 'none') {
    return <NoCity repo={full} />
  }
  return loading
}

/**
 * The page's heading, for screen readers. When the city takes the place of its loading card, the
 * card's focus is lost: it comes here, unless the screen has already taken it (the first tour).
 */
function CityHeading({ repo }: { repo: string }) {
  const ref = useRef<HTMLHeadingElement>(null)
  const { key } = useLocation()
  useEffect(() => {
    const lost = document.activeElement === null || document.activeElement === document.body
    if (key !== 'default' && lost) {
      ref.current?.focus({ preventScroll: true })
    }
  }, [key])
  return (
    <h1 ref={ref} tabIndex={-1} className="visually-hidden">
      {repo}
    </h1>
  )
}

function useCityAccount(): CityAccount | null {
  const session = useSession()
  const signOut = useSignOut()
  return useMemo(
    () =>
      session && {
        login: session.login,
        avatarSrc: session.avatarUrl ?? undefined,
        quota: quotaLine(session),
        onSignOut: () => signOut(session.login),
      },
    [session, signOut],
  )
}

// Until the Build page: says there is no city, and leads home.
function NoCity({ repo }: { repo: string }) {
  const heading = usePageFocus<HTMLHeadingElement>()
  return (
    <SiteLayout>
      <div className={styles.none}>
        <h1 ref={heading} tabIndex={-1} className="visually-hidden">
          {repo}
        </h1>
        <EmptyState
          title={TEXT.noCity(repo)}
          action={
            <LinkButton variant="primary" icon="arrow-left" href="/">
              {TEXT.home}
            </LinkButton>
          }
        >
          {TEXT.noCityBody}
        </EmptyState>
      </div>
    </SiteLayout>
  )
}
