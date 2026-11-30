import { describe, expect, it } from 'vitest'
import {
  costLabel,
  entryDate,
  entryLink,
  fetchHistoryPage,
  HistoryResponseError,
  HistorySignedOutError,
  historyCount,
  opensFailedHere,
  readHistoryPage,
  showingLine,
} from './my-analyses'

const ENTRY = {
  id: 7,
  repo: 'fastapi/fastapi',
  queuedAt: '2026-10-27T18:15:00Z',
  state: 'done',
  cost: 1,
  free: false,
}

function body(overrides: Record<string, unknown> = {}) {
  return { total: 6, usedThisMonth: 4, analyses: [ENTRY], next: null, ...overrides }
}

describe('readHistoryPage', () => {
  it('reads a page', () => {
    expect(readHistoryPage(body({ next: 7 }))).toEqual({
      total: 6,
      usedThisMonth: 4,
      entries: [
        {
          id: 7,
          repo: 'fastapi/fastapi',
          queuedAt: new Date('2026-10-27T18:15:00Z'),
          state: 'done',
          cost: 1,
          free: false,
        },
      ],
      next: 7,
    })
  })

  it('reads an administrator’s retry as free', () => {
    const page = readHistoryPage(body({ analyses: [{ ...ENTRY, cost: 0, free: true }] }))
    expect(page.entries[0]?.free).toBe(true)
  })

  it('refuses what it cannot read', () => {
    for (const bad of [
      null,
      [],
      body({ total: '6' }),
      body({ usedThisMonth: -1 }),
      body({ analyses: null }),
      body({ next: 0 }),
      body({ next: '7' }),
      body({ analyses: [{ ...ENTRY, state: 'stuck' }] }),
      body({ analyses: [{ ...ENTRY, queuedAt: 'yesterday' }] }),
      body({ analyses: [{ ...ENTRY, repo: 'fastapi' }] }),
      body({ analyses: [{ ...ENTRY, cost: 1.5 }] }),
    ]) {
      expect(() => readHistoryPage(bad)).toThrow(HistoryResponseError)
    }
  })
})

describe('fetchHistoryPage', () => {
  it('asks for the first page, then the one after an analysis', async () => {
    const asked: string[] = []
    const fetchFn = async (url: string) => {
      asked.push(url)
      return new Response(JSON.stringify(body()), { status: 200 })
    }
    await fetchHistoryPage(null, undefined, fetchFn)
    await fetchHistoryPage(41, undefined, fetchFn)
    expect(asked).toEqual(['/api/me/analyses', '/api/me/analyses?before=41'])
  })

  it('tells a session ended from a failure', async () => {
    const fetchFn = async () => new Response('{}', { status: 401 })
    await expect(fetchHistoryPage(null, undefined, fetchFn)).rejects.toThrow(HistorySignedOutError)
  })

  it('throws when the server fails', async () => {
    const fetchFn = async () => new Response('{}', { status: 503 })
    await expect(fetchHistoryPage(null, undefined, fetchFn)).rejects.toThrow(HistoryResponseError)
  })
})

describe('texts', () => {
  it('counts the history and the month', () => {
    expect(historyCount(6, 4)).toBe('6 analyses · 4 used this month')
    expect(historyCount(1, 1)).toBe('1 analysis · 1 used this month')
    expect(historyCount(34, 0)).toBe('34 analyses · 0 used this month')
    expect(historyCount(1200, 12)).toBe('1,200 analyses · 12 used this month')
    expect(historyCount(0, 0)).toBe('None yet')
  })

  it('says what a build cost, or that it was given back', () => {
    const paid = { free: false }
    expect(costLabel({ ...paid, state: 'done', cost: 1 })).toBe('1 analysis')
    expect(costLabel({ ...paid, state: 'building', cost: 1 })).toBe('1 analysis')
    expect(costLabel({ ...paid, state: 'done', cost: 5 })).toBe('5 analyses')
    expect(costLabel({ ...paid, state: 'failed', cost: 0 })).toBe('Refunded')
    expect(costLabel({ ...paid, state: 'cancelled', cost: 0 })).toBe('Refunded')
    // An administrator's retry took nothing, whatever became of it.
    expect(costLabel({ free: true, state: 'done', cost: 0 })).toBe('Free')
    expect(costLabel({ free: true, state: 'failed', cost: 0 })).toBe('Free')
  })

  it('dates a launch in the browser’s time zone', () => {
    const date = new Date('2026-10-28T09:42:00Z')
    expect(entryDate(date, 'Europe/Paris')).toBe('Oct 28, 2026 · 10:42 AM')
    expect(entryDate(date, 'America/Los_Angeles')).toBe('Oct 28, 2026 · 2:42 AM')
    expect(entryDate(new Date('2026-10-27T23:30:00Z'), 'Asia/Tokyo')).toBe('Oct 28, 2026 · 8:30 AM')
  })

  it('says how many rows show', () => {
    expect(showingLine(10, 34)).toBe('Showing 10 of 34')
  })
})

describe('entryLink', () => {
  it('leads to the repository’s page', () => {
    for (const state of ['queued', 'building', 'done', 'cancelled'] as const) {
      expect(entryLink({ id: 3, repo: 'gin-gonic/gin', state })).toEqual({
        href: '/gin-gonic/gin',
        state: null,
      })
    }
  })

  it('passes a failed build in the navigation’s state, never in the address', () => {
    expect(entryLink({ id: 3, repo: 'kubernetes/kubernetes', state: 'failed' })).toEqual({
      href: '/kubernetes/kubernetes',
      state: { failedAnalysis: 3 },
    })
  })
})

describe('opensFailedHere', () => {
  const plain = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }
  const state = { failedAnalysis: 3 }

  it('opens a failed build in place on a plain click', () => {
    expect(opensFailedHere(plain, state)).toBe(true)
  })

  it('leaves new tabs, windows and other rows to the browser', () => {
    expect(opensFailedHere(plain, null)).toBe(false)
    expect(opensFailedHere({ ...plain, button: 1 }, state)).toBe(false)
    for (const key of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const) {
      expect(opensFailedHere({ ...plain, [key]: true }, state)).toBe(false)
    }
  })
})
