import { describe, expect, it } from 'vitest'
import {
  actedToast,
  analysesEmpty,
  cancelText,
  costLabel,
  failureLabel,
  periodScope,
  rowAction,
  startedLabel,
} from './analyses-text'

const NOW = new Date('2026-11-29T16:00:00Z')
const ALL = ['queued', 'building', 'done', 'failed', 'cancelled'] as const

describe('failureLabel', () => {
  const failed = (failure: string | null, limit: number | null = null) =>
    failureLabel({ state: 'failed', failure, limit, cancelledBy: null })

  it('gives the cause with the limit it went over', () => {
    expect(failed('archive_too_large', 512 * 1024 * 1024)).toBe('Archive too large · over 512 MB')
    expect(failed('too_many_files', 50_000)).toBe('Too many files · over 50,000')
    expect(failed('unpacked_too_large', 2.5 * 1024 ** 3)).toBe('Unpacked too large · over 2.5 GB')
    expect(failed('download_timeout')).toBe('Download timeout')
    expect(failed('github_unavailable')).toBe('GitHub unavailable')
  })

  it('reads an unknown code as internal', () => {
    expect(failed('cosmic_ray')).toBe('Internal')
    expect(failed(null)).toBe('Internal')
  })

  it('says who cancelled, and nothing for the other states', () => {
    const cancelled = (cancelledBy: 'launcher' | 'admin' | null) =>
      failureLabel({ state: 'cancelled', failure: null, limit: null, cancelledBy })
    expect(cancelled('launcher')).toBe('Cancelled by user')
    expect(cancelled('admin')).toBe('Cancelled by an administrator')
    expect(cancelled(null)).toBe('Cancelled')
    expect(failureLabel({ state: 'done', failure: null, limit: null, cancelledBy: null })).toBe('')
  })
})

describe('costLabel', () => {
  it('shows units, refunds and an admin’s free retry', () => {
    expect(costLabel({ state: 'done', cost: 2, charged: true })).toBe('2')
    expect(costLabel({ state: 'failed', cost: 0, charged: true })).toBe('refunded')
    expect(costLabel({ state: 'cancelled', cost: 0, charged: false })).toBe('refunded')
    expect(costLabel({ state: 'queued', cost: 1, charged: false })).toBe('free')
  })
})

describe('rowAction', () => {
  it('offers Cancel while under way and Retry once after a failure', () => {
    expect(rowAction({ state: 'queued', retriedAs: null })).toBe('cancel')
    expect(rowAction({ state: 'building', retriedAs: null })).toBe('cancel')
    expect(rowAction({ state: 'failed', retriedAs: null })).toBe('retry')
    expect(rowAction({ state: 'failed', retriedAs: 12 })).toBeNull()
    expect(rowAction({ state: 'done', retriedAs: null })).toBeNull()
    expect(rowAction({ state: 'cancelled', retriedAs: null })).toBeNull()
  })
})

describe('startedLabel', () => {
  it('gives the time today, the day before', () => {
    expect(startedLabel(new Date('2026-11-29T15:58:00Z'), NOW, 'UTC')).toBe('3:58 PM')
    expect(startedLabel(new Date('2026-11-27T15:58:00Z'), NOW, 'UTC')).toBe('Nov 27')
  })
})

describe('analysesEmpty', () => {
  const filters = { states: ALL, period: 'today', user: '', repo: '' } as const

  it('says why the table is empty', () => {
    expect(analysesEmpty({ ...filters, states: [] }).title).toBe('No status selected')
    expect(analysesEmpty({ ...filters, user: 'ines' }).title).toBe(
      'No analysis matches these filters.',
    )
    expect(analysesEmpty({ ...filters, states: ['failed'] }).title).toBe(
      'No analysis matches these filters.',
    )
    expect(analysesEmpty(filters).title).toBe('No analyses today')
    expect(analysesEmpty({ ...filters, period: '7d' }).title).toBe('No analyses in the last 7 days')
    expect(analysesEmpty({ ...filters, period: 'all' }).title).toBe('No analyses yet')
    expect(periodScope('all')).toBe('')
  })
})

describe('cancelText', () => {
  it('says where the analysis stands and what cancelling does', () => {
    expect(
      cancelText(
        {
          repo: 'getsentry/sentry',
          launcher: 'ines-duarte',
          state: 'building',
          stage: 'analyzing',
          startedAt: new Date('2026-11-29T15:58:00Z'),
        },
        NOW,
      ),
    ).toBe(
      'getsentry/sentry started by ines-duarte is at Analyzing, 2 min in. It stops now and is marked Cancelled; the user gets the analysis back and sees “cancelled by an administrator”.',
    )
    expect(
      cancelText(
        { repo: 'acme/harbor', launcher: null, state: 'queued', stage: null, startedAt: null },
        NOW,
      ),
    ).toBe('acme/harbor is waiting in line. It leaves the line now and is marked Cancelled.')
  })
})

describe('actedToast', () => {
  const analysis = { repo: 'torvalds/linux', launcher: 'olga-petrova' }

  it('says what changed, as the mockup words it', () => {
    const retry = { id: 9 } as never
    expect(actedToast(analysis, { outcome: 'queued', analysis: retry })).toEqual({
      title: 'Retry queued for torvalds/linux',
      body: 'Started as olga-petrova, at no cost to olga-petrova.',
    })
    expect(actedToast(analysis, { outcome: 'cancelled', analysis: retry }).body).toBe(
      'olga-petrova got the analysis back. Logged in the audit log.',
    )
    expect(actedToast(analysis, { outcome: 'stored', analysis: null }).title).toBe(
      'torvalds/linux is already built',
    )
    expect(
      actedToast({ ...analysis, launcher: null }, { outcome: 'queued', analysis: retry }).body,
    ).toBe('Started at no cost to anyone.')
  })
})
