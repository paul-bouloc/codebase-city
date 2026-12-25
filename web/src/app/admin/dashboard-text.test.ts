import { describe, expect, it } from 'vitest'
import { type Dashboard, type DashboardDay, readDashboard } from './dashboard-api'
import { dashboardJson } from './dashboard-fixture'
import {
  alertsOf,
  analysesSeries,
  citiesStored,
  cpuSeries,
  failedContext,
  failureBreakdown,
  failuresSeries,
  limitContext,
  lineContext,
  newAlerts,
  signUpsContext,
  todayHeading,
  volumeUsed,
  weekTicks,
  worstDay,
} from './dashboard-text'

const PAGE = readDashboard(dashboardJson())
const NONE = { tooLarge: 0, timeout: 0, github: 0, internal: 0 }

const withAlerts = (alerts: Partial<Dashboard['alerts']>, fields: Partial<Dashboard> = {}) => ({
  ...PAGE,
  ...fields,
  alerts: { ...PAGE.alerts, ...alerts },
})

const stuck = {
  by: 'waiting',
  id: 9,
  repo: 'rust-lang/rust',
  since: new Date('2026-10-29T15:58:00Z'),
  forMs: 12.6 * 60_000,
} as const

describe('alertsOf', () => {
  it('says nothing on a calm day', () => {
    expect(alertsOf(PAGE)).toEqual([])
  })

  it('says each fact and its detail, the errors first', () => {
    const page = withAlerts({
      stuck,
      failing: { failures: { ...NONE, tooLarge: 3, github: 2, internal: 1 }, of: 50 },
      limitReachedAt: new Date('2026-10-29T14:12:00Z'),
    })
    expect(alertsOf(page, 'Europe/Paris')).toEqual([
      {
        key: 'waiting',
        tone: 'error',
        fact: 'Queue stuck for 12 minutes.',
        detail: 'rust-lang/rust has been waiting since 4:58 PM.',
      },
      {
        key: 'failing',
        tone: 'error',
        fact: 'Failure rate above 10%.',
        detail: '6 of the last 50 analyses failed, 3 of them “too large”.',
      },
      {
        key: 'limit',
        tone: 'warning',
        fact: 'Daily limit reached at 3:12 PM.',
        detail: 'New builds are refused until 1:00 AM; 4 are still queued.',
      },
    ])
  })

  it('tells a silent build from a line that waits', () => {
    const [alert] = alertsOf(
      withAlerts({ stuck: { ...stuck, by: 'silent', forMs: 180_000 } }),
      'UTC',
    )
    expect(alert).toMatchObject({
      key: 'silent',
      fact: 'A build stopped answering 3 minutes ago.',
      detail: 'rust-lang/rust has given no sign of life since 3:58 PM.',
    })
  })

  it('dates what has lasted since another day, and counts long waits in hours', () => {
    const [alert] = alertsOf(
      withAlerts({
        stuck: { ...stuck, since: new Date('2026-10-28T23:40:00Z'), forMs: 16.5 * 3_600_000 },
      }),
      'UTC',
    )
    expect(alert?.fact).toBe('Queue stuck for 16 hours.')
    expect(alert?.detail).toBe('rust-lang/rust has been waiting since Oct 28, 11:40 PM.')
  })

  it('agrees with one or none still queued', () => {
    const detail = (queued: number) =>
      alertsOf(
        withAlerts(
          { limitReachedAt: new Date('2026-10-29T14:12:00Z') },
          { line: { building: 1, queued, oldestMs: null } },
        ),
        'UTC',
      )[0]?.detail
    expect(detail(1)).toBe('New builds are refused until 12:00 AM; 1 is still queued.')
    expect(detail(0)).toBe('New builds are refused until 12:00 AM.')
  })
})

describe('newAlerts', () => {
  const waiting = alertsOf(withAlerts({ stuck }), 'UTC')
  const later = alertsOf(withAlerts({ stuck: { ...stuck, forMs: 13 * 60_000 } }), 'UTC')

  it('tells an alert that a refresh brought, once', () => {
    expect(newAlerts([], waiting)).toBe(
      'Queue stuck for 12 minutes. rust-lang/rust has been waiting since 3:58 PM.',
    )
    expect(newAlerts(waiting, later)).toBe('')
    expect(newAlerts(waiting, [])).toBe('')
  })

  it('says nothing of those there on arrival', () => {
    expect(newAlerts(null, waiting)).toBe('')
  })
})

describe('the tiles', () => {
  it('names the day of the site', () => {
    expect(todayHeading('2026-10-29')).toBe('Today · Thu, Oct 29')
  })

  it('says what is left, never below zero', () => {
    expect(limitContext(PAGE, 'Europe/Paris')).toBe('57 left · 131 launched · resets at 1:00 AM')
    expect(limitContext({ ...PAGE, siteLimit: 100 }, 'UTC')).toMatch(/^0 left · /)
  })

  it('says who waits', () => {
    expect(lineContext(PAGE.line)).toBe('4 queued · oldest waits 2 min')
    expect(lineContext({ building: 0, queued: 0, oldestMs: null })).toBe('nobody waits')
  })

  it('gives the share of failures of what ended', () => {
    expect(failedContext(PAGE.today)).toBe('5% of 125 ended')
    expect(failedContext({ failures: NONE, ended: 0 })).toBe('none ended yet')
    expect(failedContext({ failures: NONE, ended: 12 })).toBe('0% of 12 ended')
  })

  it('lists only the kinds of failure that happened', () => {
    expect(failureBreakdown({ ...NONE, github: 2 })).toEqual([{ label: 'GitHub', count: '2' }])
    expect(failureBreakdown(NONE)).toEqual([])
  })

  it('counts sign-ups', () => {
    expect([0, 1, 12].map(signUpsContext)).toEqual([
      'no new sign-up',
      '1 new sign-up',
      '12 new sign-ups',
    ])
  })
})

describe('the charts', () => {
  it('draws the days in their order, and sums them up in words', () => {
    const analyses = analysesSeries(PAGE.days)
    expect(analyses.current).toBe('today 143')
    expect(analyses.summary).toBe('Analyses per day, last 30 days. Today 143.')
    expect(analyses.points[0]).toEqual({
      label: 'Sep 30',
      value: 100,
      text: '100 analyses · 90 launched',
    })
    expect(cpuSeries(PAGE.days).points[29]).toEqual({
      label: 'Oct 29',
      value: 41,
      text: '41 min',
    })
    expect(failuresSeries(PAGE.days).points[29]).toMatchObject({ value: 6, text: '6 failures' })
  })

  it('names a day a week, then today', () => {
    expect(weekTicks(PAGE.days)).toEqual([
      { index: 0, label: 'Sep 30' },
      { index: 7, label: 'Oct 7' },
      { index: 14, label: 'Oct 14' },
      { index: 21, label: 'Oct 21' },
      { index: 29, label: 'Today' },
    ])
  })

  it('points at the worst day once it has five failures', () => {
    const day = (name: string, failures: Partial<DashboardDay['failures']>): DashboardDay => ({
      ...PAGE.today,
      day: name,
      failures: { ...NONE, ...failures },
    })
    expect(
      worstDay([
        day('2026-10-17', { internal: 2 }),
        day('2026-10-18', { github: 12, timeout: 9 }),
        day('2026-10-19', { tooLarge: 3 }),
      ]),
    ).toBe('Oct 18: 21 failures, 12 of them “GitHub”.')
    expect(worstDay([day('2026-10-18', { timeout: 5 }), day('2026-10-19', { internal: 5 })])).toBe(
      'Oct 19: 5 failures, all of them “internal”.',
    )
    expect(worstDay([day('2026-10-18', { github: 4 })])).toBeNull()
    expect(worstDay([])).toBeNull()
  })
})

describe('the storage', () => {
  it('counts the cities and what one weighs', () => {
    expect(citiesStored(PAGE.storage)).toBe('2,410 cities · 740 KB average')
    expect(citiesStored({ ...PAGE.storage, cities: 1 })).toBe('1 city · 740 KB average')
    expect(citiesStored({ ...PAGE.storage, cities: 0, averageBytes: null })).toBe(
      'No cities stored yet',
    )
  })

  it('gives the share of the volume', () => {
    expect(volumeUsed(PAGE.storage.databaseBytes, 5 * 1024 ** 3)).toBe('36% of the 5 GB volume')
  })
})
