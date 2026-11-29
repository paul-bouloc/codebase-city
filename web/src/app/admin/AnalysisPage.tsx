import { useQuery } from '@tanstack/react-query'
import { type RefObject, useEffect, useId, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { Button } from '../../ui/actions/Button'
import { LinkButton } from '../../ui/actions/LinkButton'
import { StepTimeline } from '../../ui/admin/StepTimeline'
import { Badge } from '../../ui/display/Badge'
import { EmptyState } from '../../ui/feedback/EmptyState'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { Skeleton } from '../../ui/feedback/Skeleton'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import styles from './AdminPage.module.css'
import detailStyles from './AnalysisPage.module.css'
import {
  type AnalysisDetail,
  AnalysisGoneError,
  type AnalysisReport,
  analysisDetailQuery,
  analysisHref,
} from './analyses-api'
import { ACTION_LABELS, rowAction } from './analyses-text'
import {
  type Figure,
  factsLine,
  fileFigures,
  graphFigures,
  hasTimeline,
  measuredAnything,
  sizeFigures,
  timelineNote,
  timelineOf,
} from './analysis-detail-text'
import userStyles from './UserPage.module.css'
import { useAnalysisAction, useCancelDialog } from './use-analysis-action'

const TEXT = {
  // An address that is no id is not echoed: "Analysis".
  tab: (id: number | null) => `${id === null ? 'Analysis' : `Analysis ${id}`} · Analyses · Admin`,
  breadcrumb: 'Breadcrumb',
  analyses: 'Analyses',
  title: (id: number | null) => (id === null ? 'Analysis' : `Analysis ${id}`),
  subtitle: 'Steps, sizes and counters for one run',
  openCity: 'Open the city',
  steps: 'Steps',
  notRecorded: 'Steps weren’t recorded for this analysis.',
  notRecordedText: 'It ran before the server kept its steps, sizes and counters.',
  sizes: 'Sizes',
  files: 'Files',
  graph: 'Graph',
  failedTitle: 'This analysis couldn’t be loaded.',
  failedBody: 'Nothing was changed. Check the connection, then try again.',
  tryAgain: 'Try again',
  unknownTitle: 'This analysis doesn’t exist.',
  unknownText: 'Its repository may have been removed, or the address is wrong.',
  backToAnalyses: 'Back to analyses',
  action: (action: string, repo: string) => `${action} the analysis of ${repo}`,
  retriedAs: (id: number) => `retried as #${id}`,
}

/** An id as the server has them: a whole number from 1. */
function parseId(value: string | undefined): number | null {
  if (!value || !/^[1-9][0-9]{0,15}$/.test(value)) {
    return null
  }
  const id = Number(value)
  return Number.isSafeInteger(id) ? id : null
}

interface AnalysisPageProps {
  // Fixed by tests: the clock stops.
  now?: Date
  timeZone?: string
}

/** One analysis: where its time went, step by step, and what its last run measured. */
export function AnalysisPage({ now, timeZone }: AnalysisPageProps) {
  const { id: param = '' } = useParams()
  const id = parseId(param)
  usePageTitle(pageTitle(TEXT.tab(id)))
  const heading = usePageFocus<HTMLHeadingElement>()
  // An address that cannot be an analysis asks nothing.
  const detail = useQuery({ ...analysisDetailQuery(id ?? 0), enabled: id !== null })
  const analysis = detail.data?.analysis
  return (
    <>
      <nav aria-label={TEXT.breadcrumb} className={userStyles.breadcrumb}>
        <Link to="/admin/analyses">{TEXT.analyses}</Link>
        <span aria-hidden="true">/</span>
        <span aria-current="page" className={userStyles.crumb}>
          {analysis ? `${analysis.repo} · ${analysis.sha.slice(0, 7)}` : TEXT.title(id)}
        </span>
      </nav>
      <header className={styles.header}>
        <h1 ref={heading} tabIndex={-1} className={styles.title}>
          {TEXT.title(id)}
        </h1>
        <p className={styles.subtitle}>{TEXT.subtitle}</p>
      </header>
      {id === null || detail.error instanceof AnalysisGoneError ? (
        <Unknown />
      ) : detail.data ? (
        <AnalysisBody
          detail={detail.data}
          heading={heading}
          readAt={detail.dataUpdatedAt}
          fixedNow={now}
          timeZone={timeZone}
        />
      ) : detail.isError ? (
        <InlineAlert
          tone="error"
          title={TEXT.failedTitle}
          action={
            <Button size="sm" loading={detail.isFetching} onClick={() => void detail.refetch()}>
              {TEXT.tryAgain}
            </Button>
          }
        >
          {TEXT.failedBody}
        </InlineAlert>
      ) : (
        <div className={userStyles.loading} aria-busy="true">
          <Skeleton width="100%" height="72px" />
          <Skeleton width="100%" height="260px" />
        </div>
      )}
    </>
  )
}

function Unknown() {
  return (
    <div className={detailStyles.centered}>
      <EmptyState
        compact
        title={TEXT.unknownTitle}
        action={<Link to="/admin/analyses">{TEXT.backToAnalyses}</Link>}
      >
        {TEXT.unknownText}
      </EmptyState>
    </div>
  )
}

/** The time now, read again every second while the analysis is not over. */
function useClock(fixed: Date | undefined, ticking: boolean): Date {
  const [now, setNow] = useState(() => fixed ?? new Date())
  useEffect(() => {
    if (fixed || !ticking) {
      return
    }
    setNow(new Date())
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [fixed, ticking])
  return fixed ?? now
}

interface AnalysisBodyProps {
  detail: AnalysisDetail
  // Takes the focus back when the button that had it goes.
  heading: RefObject<HTMLHeadingElement | null>
  // When the server's answer came, in ms: a wait or a run has gone on since.
  readAt: number
  fixedNow?: Date
  timeZone?: string
}

function AnalysisBody({ detail, heading, readAt, fixedNow, timeZone }: AnalysisBodyProps) {
  const { analysis, report } = detail
  const live = analysis.state === 'queued' || analysis.state === 'building'
  const now = useClock(fixedNow, live)
  const action = useAnalysisAction()
  const cancelling = useCancelDialog(now, [analysis])
  const stepsId = useId()
  const sinceRead = Math.max(0, now.getTime() - readAt)
  const runMs =
    analysis.state === 'building'
      ? (analysis.durationMs ?? 0) + sinceRead
      : (analysis.durationMs ?? 0)
  // Both from the server's figures, so that a browser clock set wrong changes nothing.
  const waitedMs =
    analysis.state === 'queued' ? (detail.queuedMs ?? 0) + sinceRead : (detail.queuedMs ?? 0)
  const timeline = timelineOf(detail, runMs, waitedMs)
  const offered = rowAction(analysis)
  // The last action button to have the focus. Each new reading may take it away (a retried failure
  // has no Retry, a cancelled or ended build no Cancel): the heading then takes the focus back
  // rather than leaving it on nothing.
  const lastFocused = useRef<Element | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new reading may take the focused button away
  useEffect(() => {
    const gone = lastFocused.current && !lastFocused.current.isConnected
    const lost = document.activeElement === document.body || document.activeElement === null
    if (!cancelling.open && gone && lost) {
      lastFocused.current = null
      heading.current?.focus()
    }
  }, [detail, cancelling.open, heading])
  return (
    <>
      <section className={userStyles.identity}>
        <div className={userStyles.who}>
          <p className={userStyles.whoLine}>
            <span className={userStyles.login}>{analysis.repo}</span>
            <Badge kind="status" status={analysis.state} />
          </p>
          <p className={detailStyles.commit} title={analysis.sha}>
            {analysis.sha.slice(0, 7)}
          </p>
          <p className={userStyles.facts}>
            {factsLine(detail, runMs, waitedMs, now, timeZone)}
            {analysis.retriedAs !== null && (
              <>
                {' · '}
                <Link to={analysisHref(analysis.retriedAs)} className={detailStyles.factLink}>
                  {TEXT.retriedAs(analysis.retriedAs)}
                </Link>
              </>
            )}
          </p>
        </div>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: only notes where the focus was */}
        <div
          className={userStyles.actions}
          onFocus={(event) => {
            lastFocused.current = event.target
          }}
        >
          {detail.cityStored && (
            <LinkButton href={`/${analysis.repo}/at/${analysis.sha}`}>{TEXT.openCity}</LinkButton>
          )}
          {offered && (
            <Button
              key={offered}
              aria-label={TEXT.action(ACTION_LABELS[offered], analysis.repo)}
              loading={action.isPending}
              onClick={() => {
                // The button pressed, even where focus events do not come (a page without the
                // focus).
                lastFocused.current = document.activeElement
                if (offered === 'cancel') {
                  cancelling.ask(analysis)
                } else if (!action.isPending) {
                  action.mutate({ analysis, action: 'retry' })
                }
              }}
            >
              {ACTION_LABELS[offered]}
            </Button>
          )}
        </div>
      </section>
      <section className={userStyles.card} aria-labelledby={stepsId}>
        <h2 id={stepsId} className="eyebrow-mono">
          {TEXT.steps}
        </h2>
        {hasTimeline(detail) ? (
          <StepTimeline
            label={TEXT.steps}
            queue={timeline.queue}
            steps={timeline.steps}
            total={timeline.total}
            note={timelineNote(timeline.total)}
          />
        ) : (
          <div className={detailStyles.centered}>
            <EmptyState compact title={TEXT.notRecorded}>
              {TEXT.notRecordedText}
            </EmptyState>
          </div>
        )}
      </section>
      {/* Queued again, a run cut short is not this one's. */}
      {report && analysis.state !== 'queued' && measuredAnything(report) && (
        <Counters report={report} />
      )}
      {cancelling.dialog}
    </>
  )
}

function Counters({ report }: { report: AnalysisReport }) {
  return (
    <div className={detailStyles.cards}>
      <FigureCard title={TEXT.sizes} figures={sizeFigures(report)} />
      <FigureCard title={TEXT.files} figures={fileFigures(report)} />
      <FigureCard title={TEXT.graph} figures={graphFigures(report)} />
    </div>
  )
}

function FigureCard({ title, figures }: { title: string; figures: Figure[] }) {
  const titleId = useId()
  return (
    <section className={userStyles.card} aria-labelledby={titleId}>
      <h2 id={titleId} className="eyebrow-mono">
        {title}
      </h2>
      <dl className={detailStyles.figures}>
        {figures.map((figure) => (
          <div key={figure.label} className={detailStyles.figure}>
            <dt>{figure.label}</dt>
            <dd>{figure.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
