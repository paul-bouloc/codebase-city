import {
  type UseMutationResult,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { type Ref, type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { AnalysisResult } from '../../data/generated/AnalysisResult'
import { ExternalLink } from '../../ui/actions/ExternalLink'
import { Icon } from '../../ui/brand/Icon'
import { Skeleton } from '../../ui/feedback/Skeleton'
import { type CityAnswer, cityQuery } from '../city/city-request'
import { HomeUrlField } from '../home/HomeUrlField'
import { ProgressPage } from '../progress/ProgressPage'
import { type BranchNote, readBranchNote } from '../repo/branch-note'
import { failedToShow, forgetFailedAnalysis, readFailedAnalysis } from '../repo/failed-analysis'
import { isGithubDown, type RepoDescription, repoQuery } from '../repo/repo-request'
import { fullName, type RepoName } from '../routes/repo-name'
import { usePageFocus } from '../routes/use-page'
import { signInHref } from '../session/sign-in'
import { SESSION_KEY, useSessionState } from '../session/use-session'
import { ChartSea } from '../site/ChartSea'
import { SiteLayout } from '../site/SiteLayout'
import { GALLERY_PATH } from '../site/site-links'
import styles from './BuildPage.module.css'
import { BuildPanel } from './BuildPanel'
import { keepBuildIntent, takeBuildIntent } from './build-intent'
import { languageColour, starCount } from './build-text'
import { type LaunchOutcome, launchAnalysis } from './launch'
import { type PanelState, panelBeforeLaunch } from './panel-state'

const TEXT = {
  back: 'Gallery',
  notBuilt: 'Not built yet',
  notFound: 'Not found',
  notFoundTitle: 'We couldn’t find a public repository at',
  notFoundBody:
    'Check the spelling. If the repository is private, we can’t build it: Codebase City only reads public code.',
  orGallery: 'Or explore the gallery',
  noDescription: 'No description.',
  githubDown: 'Details unavailable while GitHub is unreachable.',
  unavailable: 'Details unavailable right now.',
  loading: 'Loading repository details',
  stars: 'Stars',
  branch: 'Default branch',
  language: 'Language',
  viewOnGithub: 'View on GitHub',
  branchNote: 'Only the default branch is supported for now. Showing',
  branchPasted: 'Your link pointed to',
  seaTitle: 'Open sea, for now',
  seaBody: 'The islands appear here once the code is read.',
  nothingTitle: 'Nothing to chart here',
  nothingBody: 'No public repository at this address.',
}

// Under this, a quick answer shows nothing but the name.
const SKELETON_DELAY_MS = 300
// When the session is unknown, the panel assumes the usual daily quota.
const DEFAULT_LIMIT = 10

interface BuildPageProps {
  name: RepoName
  // Built after all (meanwhile, or by someone else): the page shows the city instead.
  onCityBuilt: () => void
}

/**
 * `/{owner}/{repo}` before its city exists: the repository, what building it costs, and the
 * button, or why not. `city`, `analysis` and `launch` are asked again on arrival: a description
 * from the home page may be a minute old.
 */
export function BuildPage({ name, onCityBuilt }: BuildPageProps) {
  const described = useQuery({ ...repoQuery(name), refetchOnMount: 'always' })
  const answer = described.data
  const repo = answer?.kind === 'repo' ? answer.repo : null
  const [notFoundAtLaunch, setNotFoundAtLaunch] = useState(false)
  const builtAlready = repo?.city != null
  // Renamed, or typed in another case: cities are stored under GitHub's name, the page moves there.
  const moved = repo !== null && repo.repo.toLowerCase() !== fullName(name).toLowerCase()
  const location = useLocation()
  const navigate = useNavigate()
  // The analysis the page follows: kept once over, to tell how it ended.
  const [followed, setFollowed] = useState<number | null>(null)
  // A failed analysis opened from the account's history, until a build is asked for again.
  const [historyFailure, setHistoryFailure] = useState(() => readFailedAnalysis(location.state))
  // An analysis found gone (removed with its repository) is not followed again.
  const [dropped, setDropped] = useState<number | null>(null)
  const analysisId = repo?.analysis?.id ?? null
  useEffect(() => {
    if (analysisId !== null) {
      setFollowed(analysisId)
    }
  }, [analysisId])

  useEffect(() => {
    if (moved && repo) {
      void navigate(`/${repo.repo}`, { replace: true, state: location.state })
    } else if (builtAlready && followed === null && analysisId === null) {
      // A followed build opens its city itself, after showing it.
      onCityBuilt()
    }
  }, [moved, repo, builtAlready, followed, analysisId, onCityBuilt, navigate, location.state])

  const heading = usePageFocus<HTMLHeadingElement>()
  const branchNote = readBranchNote(location.state)
  const client = useQueryClient()
  // Sent again to this address from the not-found field: start over.
  const { key } = location
  const notFoundKey = useRef(key)
  if (notFoundAtLaunch && notFoundKey.current !== key) {
    notFoundKey.current = key
    setNotFoundAtLaunch(false)
  }
  const notFound = answer?.kind === 'not-found' || notFoundAtLaunch
  // Without any description: GitHub down, or the network or the server failing.
  const failure: Failure | null =
    described.isError && !repo ? (isGithubDown(described.error) ? 'github' : 'other') : null
  const githubUrl = `https://github.com/${repo?.repo ?? fullName(name)}`
  const session = useSessionState()
  const panelRef = useRef<HTMLDivElement>(null)
  // A refusal at launch stands until the server is asked again.
  const [refused, setRefused] = useState<PanelState | null>(null)
  const onRefresh = async () => (await described.refetch()).isSuccess
  const launch = useMutation({
    mutationFn: (repoName: string) =>
      launchAnalysis(repoName, session?.quota.limit ?? DEFAULT_LIMIT),
    onSuccess: async (outcome: LaunchOutcome) => {
      // Whatever the answer, the old failure gives way to it, now and after a reload.
      setHistoryFailure(null)
      forgetFailedAnalysis()
      // What is left today may have changed, whatever the answer.
      void client.invalidateQueries({ queryKey: SESSION_KEY })
      switch (outcome.kind) {
        case 'queued':
          setRefused(null)
          // The description now has the analysis: the page follows it, and the focus that was on
          // the button goes to what replaced it.
          await onRefresh()
          requestAnimationFrame(() => panelRef.current?.focus({ preventScroll: true }))
          return
        case 'ready':
          setFollowed(null)
          onCityBuilt()
          return
        case 'not-found':
          setFollowed(null)
          notFoundKey.current = key
          setNotFoundAtLaunch(true)
          // The field below asks GitHub again rather than trust this description.
          void client.invalidateQueries({ queryKey: repoQuery(name).queryKey })
          requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }))
          return
        case 'refused':
          if (outcome.panel.kind === 'expired') {
            await client.cancelQueries({ queryKey: SESSION_KEY })
            client.setQueryData(SESSION_KEY, null)
          }
          setFollowed(null)
          setRefused(outcome.panel)
          requestAnimationFrame(() => panelRef.current?.focus({ preventScroll: true }))
      }
    },
  })
  const openCity = useCallback(
    (result: AnalysisResult | null) => {
      if (result) {
        // Read already: the page becomes the city without asking again.
        const answer: CityAnswer = { kind: 'city', result }
        client.setQueryData(cityQuery(name).queryKey, () => answer)
      } else {
        onCityBuilt()
      }
    },
    [client, name, onCityBuilt],
  )

  // The description's analysis shows at once, before the page holds on to it. A failed one opened
  // from the account's history shows once nothing else is under way.
  const candidate =
    followed ?? analysisId ?? failedToShow(historyFailure, repo !== null, analysisId)
  const following = candidate === dropped ? null : candidate
  if (following !== null && !notFound) {
    return (
      <SiteLayout>
        <ProgressPage
          // Another analysis, after Try again: a new stream from scratch.
          key={following}
          name={name}
          analysisId={following}
          quota={session?.quota ?? null}
          launching={launch.isPending}
          onBuild={() => launch.mutate(repo?.repo ?? fullName(name))}
          onOpenCity={openCity}
          onGone={() => {
            setDropped(following)
            setFollowed(null)
            // The description tells what is left of the repository.
            void described.refetch()
          }}
          panelRef={panelRef}
        />
      </SiteLayout>
    )
  }

  return (
    <SiteLayout>
      <div className={styles.page}>
        <div className={styles.column} aria-busy={!answer && !failure}>
          <a className={styles.back} href={GALLERY_PATH}>
            <Icon name="arrow-left" size={16} />
            {TEXT.back}
          </a>
          {notFound ? (
            <NotFound name={name} headingRef={heading} />
          ) : (
            <>
              {branchNote && <BranchNoteView note={branchNote} />}
              <RepoHead name={name} repo={repo} failure={failure} headingRef={heading} />
              {repo && <RepoFacts repo={repo} githubUrl={githubUrl} />}
              {repo || failure ? (
                <Panel
                  repo={repo}
                  failure={failure}
                  githubUrl={githubUrl}
                  refreshing={described.isFetching}
                  onRefresh={onRefresh}
                  launch={launch}
                  refused={refused}
                  onRefusalCleared={() => setRefused(null)}
                  panelRef={panelRef}
                />
              ) : (
                <Loading />
              )}
            </>
          )}
        </div>
        <figure className={styles.figure}>
          <div aria-hidden="true">
            <ChartSea className={styles.sea} />
          </div>
          <figcaption className={styles.caption}>
            <span className={styles.captionTitle}>
              {notFound ? TEXT.nothingTitle : TEXT.seaTitle}
            </span>
            <span className={styles.captionBody}>{notFound ? TEXT.nothingBody : TEXT.seaBody}</span>
          </figcaption>
        </figure>
      </div>
    </SiteLayout>
  )
}

type Failure = 'github' | 'other'

interface PanelProps {
  repo: RepoDescription | null
  // Why there is no description, when there is none.
  failure: Failure | null
  githubUrl: string
  refreshing: boolean
  // Asks the server again about the repository; resolves to whether it answered.
  onRefresh: () => Promise<boolean>
  launch: UseMutationResult<LaunchOutcome, Error, string>
  refused: PanelState | null
  onRefusalCleared: () => void
  panelRef: RefObject<HTMLDivElement | null>
}

/** The panel: what the description allows, then what the server answered at launch. */
function Panel({
  repo,
  failure,
  githubUrl,
  refreshing,
  onRefresh,
  launch,
  refused,
  onRefusalCleared,
  panelRef,
}: PanelProps) {
  const session = useSessionState()

  // A build asked for before signing in again starts on the way back, once.
  const intentRead = useRef(false)
  const canBuild = repo !== null && session !== undefined
  const ready = repo && session !== undefined && panelBeforeLaunch(repo, session).kind === 'ready'
  useEffect(() => {
    if (!canBuild || intentRead.current || !repo) {
      return
    }
    intentRead.current = true
    if (takeBuildIntent(repo.repo) && ready) {
      launch.mutate(repo.repo)
    }
  }, [canBuild, ready, repo, launch])

  if (!repo) {
    return (
      <BuildPanel
        state={{ kind: failure === 'github' ? 'github-down' : 'load-failed' }}
        repo=""
        cost={null}
        githubUrl={githubUrl}
        launching={false}
        refreshing={refreshing}
        now={new Date()}
        onBuild={() => {}}
        onSignIn={() => {}}
        onSignInAgain={() => {}}
        onRefresh={() => void onRefresh()}
        panelRef={panelRef}
      />
    )
  }
  if (session === undefined) {
    return <PanelSkeleton />
  }
  const signIn = () => window.location.assign(signInHref(window.location))
  return (
    <BuildPanel
      state={refused ?? panelBeforeLaunch(repo, session)}
      repo={repo.repo}
      cost={repo.launch.cost}
      githubUrl={githubUrl}
      launching={launch.isPending}
      refreshing={refreshing}
      now={new Date()}
      onBuild={() => launch.mutate(repo.repo)}
      onSignIn={signIn}
      onSignInAgain={() => {
        keepBuildIntent(repo.repo)
        signIn()
      }}
      // The refusal stays, its button spinning, until a new answer replaces it; a failed one leaves
      // it in place.
      onRefresh={() =>
        void onRefresh().then((answered) => {
          if (answered) {
            onRefusalCleared()
          }
        })
      }
      panelRef={panelRef}
    />
  )
}

interface RepoHeadProps {
  name: RepoName
  repo: RepoDescription | null
  failure: Failure | null
  headingRef: Ref<HTMLHeadingElement>
}

/** The badge, the name (from the address until GitHub spells it) and the description. */
function RepoHead({ name, repo, failure, headingRef }: RepoHeadProps) {
  const [owner, repoName] = repo ? splitName(repo.repo) : [name.owner, name.repo]
  const description = repo
    ? (repo.description ?? TEXT.noDescription)
    : failure
      ? failure === 'github'
        ? TEXT.githubDown
        : TEXT.unavailable
      : null
  const muted = !repo?.description
  return (
    <div className={styles.head}>
      <span className={styles.notBuilt}>{TEXT.notBuilt}</span>
      <h1 ref={headingRef} tabIndex={-1} className={styles.name}>
        <span className={styles.owner}>{owner}/</span>
        <span className={styles.repo}>{repoName}</span>
      </h1>
      {description !== null ? (
        <p className={muted ? `${styles.description} ${styles.muted}` : styles.description}>
          {description}
        </p>
      ) : (
        <DescriptionSkeleton />
      )}
    </div>
  )
}

function splitName(full: string): [string, string] {
  const slash = full.indexOf('/')
  return [full.slice(0, slash), full.slice(slash + 1)]
}

function RepoFacts({ repo, githubUrl }: { repo: RepoDescription; githubUrl: string }) {
  return (
    <div className={styles.facts}>
      <dl className={styles.factList}>
        <div className={styles.fact}>
          <dt>
            <Icon name="star" size={16} className={styles.factIcon} />
            <span className="visually-hidden">{TEXT.stars}</span>
          </dt>
          <dd>{starCount(repo.stars)}</dd>
        </div>
        <div className={styles.fact}>
          <dt className={styles.factLabel}>{TEXT.branch}</dt>
          <dd>
            <code className={styles.code}>{repo.defaultBranch}</code>
          </dd>
        </div>
        {repo.language && (
          <div className={styles.fact}>
            <dt>
              <span className={styles.dot} data-language={languageColour(repo.language)} />
              <span className="visually-hidden">{TEXT.language}</span>
            </dt>
            <dd>{repo.language}</dd>
          </div>
        )}
      </dl>
      <ExternalLink className={styles.link} href={githubUrl}>
        {TEXT.viewOnGithub}
        <Icon name="external" size={14} />
      </ExternalLink>
    </div>
  )
}

function BranchNoteView({ note }: { note: BranchNote }) {
  return (
    <div role="status" className={styles.branchNote}>
      <Icon name="info" size={18} className={styles.branchIcon} />
      <span>
        {TEXT.branchNote} <code className={styles.noteCode}>{note.shown}</code>.
        {note.pasted !== null && (
          <span className={styles.branchPasted}>
            {TEXT.branchPasted} <code className={styles.noteCode}>{note.pasted}</code>.
          </span>
        )}
      </span>
    </div>
  )
}

function NotFound({ name, headingRef }: { name: RepoName; headingRef: Ref<HTMLHeadingElement> }) {
  const full = fullName(name)
  return (
    <div className={styles.notFound}>
      <span className={styles.notFoundBadge}>{TEXT.notFound}</span>
      <h1 ref={headingRef} tabIndex={-1} className={styles.notFoundTitle}>
        {TEXT.notFoundTitle} <code className={styles.titleCode}>{full}</code>.
      </h1>
      <p className={styles.notFoundBody}>{TEXT.notFoundBody}</p>
      <div className={styles.field}>
        <HomeUrlField size="md" showLabel initialValue={`github.com/${full}`} />
      </div>
      <a className={styles.galleryLink} href={GALLERY_PATH}>
        {TEXT.orGallery}
      </a>
    </div>
  )
}

/** Nothing for a quick answer; skeletons after a moment. */
function useLate(ms: number): boolean {
  const [late, setLate] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), ms)
    return () => clearTimeout(timer)
  }, [ms])
  return late
}

function DescriptionSkeleton() {
  const late = useLate(SKELETON_DELAY_MS)
  return late ? (
    <span className={styles.lines}>
      <Skeleton width="92%" height="16px" />
      <Skeleton width="60%" height="16px" />
      <span role="status" className="visually-hidden">
        {TEXT.loading}
      </span>
    </span>
  ) : null
}

function Loading() {
  const late = useLate(SKELETON_DELAY_MS)
  if (!late) {
    return null
  }
  return (
    <>
      <span className={styles.factSkeletons}>
        <Skeleton width="96px" height="20px" />
        <Skeleton width="150px" height="20px" />
        <Skeleton width="70px" height="20px" />
      </span>
      <PanelSkeleton />
    </>
  )
}

function PanelSkeleton() {
  return (
    <div className={styles.panelSkeleton} aria-hidden="true">
      <Skeleton width="70%" height="18px" />
      <Skeleton width="45%" height="14px" />
      <Skeleton width="100%" height="62px" />
      <Skeleton width="100%" height="48px" />
    </div>
  )
}
