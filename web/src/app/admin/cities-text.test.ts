import { describe, expect, it } from 'vitest'
import { AdminResponseError } from './admin-api'
import { CityGoneError, CommitGoneError, RepoUnavailableError } from './cities-api'
import {
  citiesEmpty,
  failedToast,
  lastViewedLabel,
  olderLabel,
  purgedToast,
  purgeText,
  rebuiltToast,
  storedSummary,
  wholeLabel,
} from './cities-text'

const MB = 1024 * 1024
const commit = (sha: string, bytes: number) => ({ sha, committedAt: new Date(), bytes })
const CITY = {
  repo: 'kubernetes/kubernetes',
  commits: [commit('41ac90e'.padEnd(40, '0'), 3 * MB), commit('b'.repeat(40), 1.6 * MB)],
  bytes: 4.6 * MB,
}

describe('cities-text', () => {
  it('sums up every stored city', () => {
    expect(storedSummary(2410, 1.8 * 1024 * MB)).toBe('2,410 cities · 1.8 GB')
    expect(storedSummary(1, 740 * 1024)).toBe('1 city · 740 KB')
  })

  it('names the older commits and the last view', () => {
    expect(olderLabel(CITY, false)).toEqual({
      text: '+1 older',
      name: 'Show the 2 stored commits',
    })
    expect(olderLabel(CITY, true).text).toBe('Hide older')
    const now = new Date('2026-11-29T16:00:00Z')
    expect(lastViewedLabel({ lastViewedAt: new Date('2026-11-29T15:58:00Z') }, now)).toBe(
      '2 min ago',
    )
    expect(lastViewedLabel({ lastViewedAt: null }, now)).toBe('Never')
  })

  it('says why the table is empty', () => {
    expect(citiesEmpty('all', '').title).toBe('No cities stored yet')
    expect(citiesEmpty('featured', '').title).toBe('No featured city')
    expect(citiesEmpty('hidden', '').title).toBe('No hidden city')
    expect(citiesEmpty('hidden', ' flask ').title).toBe('No city matches “flask”.')
  })

  it('says what a purge deletes', () => {
    expect(purgeText(CITY, null)).toBe(
      'This deletes the city and its stored commits (4.6 MB). Links to it will show “Build this city” again; the analysis history stays.',
    )
    expect(purgeText({ ...CITY, commits: CITY.commits.slice(0, 1) }, null)).toContain(
      'its stored commit (',
    )
    expect(purgeText(CITY, 'b'.repeat(40))).toBe(
      'This deletes commit bbbbbbb (1.6 MB). Links to this version stop opening; the city keeps its other commits and the analysis history stays.',
    )
    expect(wholeLabel(CITY)).toBe('The whole repository (2 commits)')
  })

  it('says what changed in its toasts', () => {
    expect(purgedToast(CITY.repo, null, { bytes: 4.6 * MB, whole: true })).toEqual({
      tone: 'success',
      title: 'kubernetes/kubernetes purged',
      body: '4.6 MB freed. Logged in the audit log.',
    })
    expect(purgedToast(CITY.repo, 'b'.repeat(40), { bytes: 1.6 * MB, whole: false }).title).toBe(
      'kubernetes/kubernetes · bbbbbbb purged',
    )
    // The only commit took the whole city with it.
    expect(purgedToast(CITY.repo, 'b'.repeat(40), { bytes: MB, whole: true }).title).toBe(
      'kubernetes/kubernetes purged',
    )
    const sha = 'c'.repeat(40)
    expect(rebuiltToast('a/b', { outcome: 'queued', sha, analysis: 3 })).toEqual({
      tone: 'success',
      title: 'Rebuild queued for a/b',
      body: 'At no cost to anyone. Logged in the audit log.',
    })
    expect(rebuiltToast('a/b', { outcome: 'joined', sha, analysis: 3 }).tone).toBe('info')
    expect(rebuiltToast('a/b', { outcome: 'stored', sha, analysis: null }).title).toBe(
      'a/b is up to date',
    )
  })

  it('tells failures apart', () => {
    expect(failedToast(new CityGoneError('gone'), { repo: 'a/b' })).toMatchObject({
      ends: true,
      toast: { tone: 'info', title: 'a/b is no longer stored' },
    })
    expect(
      failedToast(new CommitGoneError('gone'), { repo: 'a/b', commit: 'b'.repeat(40) }),
    ).toMatchObject({
      ends: true,
      toast: {
        tone: 'info',
        title: 'Commit bbbbbbb is no longer stored',
        body: 'It was purged meanwhile; a/b keeps its other commits.',
      },
    })
    expect(failedToast(new RepoUnavailableError('gone'), { repo: 'a/b' })).toMatchObject({
      ends: false,
      toast: { tone: 'error', title: 'a/b can’t be rebuilt' },
    })
    expect(failedToast(new AdminResponseError('503'), { repo: 'a/b' }).toast.title).toBe(
      'The change couldn’t be saved.',
    )
    expect(
      failedToast(new AdminResponseError('503'), { repo: 'a/b', rebuild: true }).toast.title,
    ).toBe('a/b couldn’t be rebuilt')
  })
})
