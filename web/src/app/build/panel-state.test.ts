import { describe, expect, it } from 'vitest'
import type { RepoDescription } from '../repo/repo-request'
import type { Session } from '../session/session'
import { panelBeforeLaunch } from './panel-state'

const resetsAt = new Date('2026-11-29T00:00:00Z')

function repo(change: Partial<RepoDescription> = {}): RepoDescription {
  return {
    repo: 'pallets/flask',
    description: null,
    stars: 1,
    language: null,
    defaultBranch: 'main',
    head: { sha: 'abc', committedAt: new Date('2026-11-27T10:00:00Z') },
    city: null,
    analysis: null,
    launch: { maintenance: null, siteLimitReached: false },
    ...change,
  }
}

function session(change: Partial<Session> = {}): Session {
  return {
    login: 'lena',
    avatarUrl: null,
    blocked: false,
    quota: { left: 7, limit: 10, resetsAt },
    ...change,
  }
}

const capped = { maintenance: null, siteLimitReached: true }
const paused = { maintenance: { until: null }, siteLimitReached: true }

describe('panelBeforeLaunch', () => {
  it('offers the button with the quota', () => {
    expect(panelBeforeLaunch(repo(), session())).toEqual({
      kind: 'ready',
      quota: { left: 7, limit: 10, resetsAt },
    })
  })

  it('shows an analysis that waits or runs, whoever started it', () => {
    const analysis = { id: 4, state: 'queued', stage: null, queuedAt: resetsAt }
    expect(panelBeforeLaunch(repo({ analysis, launch: paused }), null)).toEqual({
      kind: 'in-progress',
      queued: true,
    })
    const running = { ...analysis, state: 'building', stage: 'analyzing' }
    expect(panelBeforeLaunch(repo({ analysis: running }), session())).toEqual({
      kind: 'in-progress',
      queued: false,
    })
  })

  it('asks a visitor to sign in', () => {
    expect(panelBeforeLaunch(repo(), null)).toEqual({ kind: 'signed-out' })
  })

  it('says an empty repository has nothing to build, before anything else', () => {
    expect(panelBeforeLaunch(repo({ head: null, launch: paused }), null)).toEqual({
      kind: 'empty',
    })
  })

  it('puts maintenance first, for everyone', () => {
    const until = new Date('2026-11-28T15:00:00Z')
    const launch = { maintenance: { until }, siteLimitReached: true }
    expect(panelBeforeLaunch(repo({ launch }), null)).toEqual({ kind: 'maintenance', until })
    expect(panelBeforeLaunch(repo({ launch }), session({ blocked: true }))).toEqual({
      kind: 'maintenance',
      until,
    })
  })

  it('shows the site limit to a visitor instead of signing in', () => {
    expect(panelBeforeLaunch(repo({ launch: capped }), null)).toEqual({ kind: 'site-limit' })
  })

  it('checks a blocked account before the site limit, as the server does', () => {
    expect(panelBeforeLaunch(repo({ launch: capped }), session({ blocked: true }))).toEqual({
      kind: 'blocked',
    })
  })

  it('checks the site limit before the quota', () => {
    const empty = session({ quota: { left: 0, limit: 10, resetsAt } })
    expect(panelBeforeLaunch(repo({ launch: capped }), empty)).toEqual({ kind: 'site-limit' })
  })

  it('says when the quota is used up', () => {
    const empty = session({ quota: { left: 0, limit: 10, resetsAt } })
    expect(panelBeforeLaunch(repo(), empty)).toEqual({
      kind: 'quota-exhausted',
      quota: { left: 0, limit: 10, resetsAt },
    })
  })
})
