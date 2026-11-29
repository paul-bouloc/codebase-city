import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { AdminNotFoundError, AdminResponseError } from './admin-api'
import {
  actOnUser,
  readUserActed,
  readUserDetail,
  readUserHistory,
  readUsersPage,
  UserNotFoundError,
  type UsersFilter,
  userQuery,
  usersUrl,
  userUrl,
} from './users-api'

const USER = {
  login: 'lena-okafor',
  githubId: 48213377,
  avatarUrl: null,
  signedUpAt: '2026-03-04T10:00:00Z',
  lastSeenAt: '2026-11-29T08:00:00Z',
  today: 3,
  limit: 10,
  customQuota: null,
  total: 61,
  cpuMs: 1_080_000,
  blocked: false,
}

const DETAIL = { user: USER, defaultQuota: 10, block: null }

const DEFAULTS: UsersFilter = {
  search: '',
  status: 'all',
  sort: 'today',
  descending: true,
  page: 1,
}

function answer(status: number, body: unknown = {}) {
  return async () => new Response(JSON.stringify(body), { status })
}

describe('readUsersPage', () => {
  it('reads users with their dates', () => {
    const page = readUsersPage({ total: 1, page: 1, pageSize: 25, users: [USER] })
    expect(page.users[0]?.signedUpAt).toEqual(new Date('2026-03-04T10:00:00Z'))
    expect(page.users[0]?.cpuMs).toBe(1_080_000)
  })

  it('refuses what is not a page of users', () => {
    expect(() => readUsersPage({ total: 1, page: 1, pageSize: 0, users: [] })).toThrow(
      AdminResponseError,
    )
    expect(() =>
      readUsersPage({ total: 1, page: 1, pageSize: 25, users: [{ ...USER, today: -1 }] }),
    ).toThrow(AdminResponseError)
    expect(() =>
      readUsersPage({ total: 1, page: 1, pageSize: 25, users: [{ ...USER, signedUpAt: 'x' }] }),
    ).toThrow(AdminResponseError)
  })
})

describe('readUserDetail', () => {
  it('reads a block', () => {
    const detail = readUserDetail({
      ...DETAIL,
      user: { ...USER, blocked: true },
      block: { at: '2026-10-29T16:15:00Z', by: 'theo-marchand', reason: 'Scripted builds.' },
    })
    expect(detail.block).toEqual({
      at: new Date('2026-10-29T16:15:00Z'),
      by: 'theo-marchand',
      reason: 'Scripted builds.',
    })
  })

  it('refuses a block without a date', () => {
    expect(() => readUserDetail({ ...DETAIL, block: { by: null, reason: null } })).toThrow(
      AdminResponseError,
    )
  })

  it('reads what an action did', () => {
    expect(readUserActed({ ...DETAIL, changed: true, cancelled: 1 }).cancelled).toBe(1)
    expect(() => readUserActed(DETAIL)).toThrow(AdminResponseError)
  })
})

describe('readUserHistory', () => {
  const ANALYSIS = {
    id: 9,
    repo: 'microsoft/vscode',
    sha: 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0',
    queuedAt: '2026-11-29T10:42:00Z',
    state: 'done',
    error: null,
    durationMs: 151_000,
    cost: 2,
    charged: true,
  }

  it('reads analyses', () => {
    const history = readUserHistory({ total: 1, page: 1, pageSize: 25, analyses: [ANALYSIS] })
    expect(history.analyses[0]?.queuedAt).toEqual(new Date('2026-11-29T10:42:00Z'))
  })

  it('refuses an unknown state', () => {
    expect(() =>
      readUserHistory({
        total: 1,
        page: 1,
        pageSize: 25,
        analyses: [{ ...ANALYSIS, state: 'running' }],
      }),
    ).toThrow(AdminResponseError)
  })
})

describe('usersUrl', () => {
  it('says only what differs from the defaults', () => {
    expect(usersUrl(DEFAULTS)).toBe('/api/admin/users')
    expect(
      usersUrl({
        search: ' lena ',
        status: 'blocked',
        sort: 'cpu',
        descending: false,
        page: 3,
      }),
    ).toBe('/api/admin/users?search=lena&status=blocked&sort=cpu&order=asc&page=3')
  })

  it('escapes a login', () => {
    expect(userUrl('a/b', '/block')).toBe('/api/admin/users/a%2Fb/block')
  })
})

describe('userQuery', () => {
  const read = (fetchFn: () => Promise<Response>) =>
    new QueryClient().fetchQuery(userQuery('lena-okafor', fetchFn))

  it('tells an unknown user from the admin’s 404', async () => {
    await expect(read(answer(404, { code: 'no_such_user' }))).rejects.toThrow(UserNotFoundError)
    const hidden = read(answer(404, { code: 'not_found' }))
    await expect(hidden).rejects.toThrow(AdminNotFoundError)
    await expect(read(answer(500))).rejects.toThrow(AdminResponseError)
  })

  it('reads the user', async () => {
    const detail = await read(answer(200, DETAIL))
    expect(detail.user.login).toBe('lena-okafor')
  })
})

describe('actOnUser', () => {
  it('sends each action to its route', async () => {
    const sent: [string, string | undefined, unknown][] = []
    const fetchFn = async (url: string, init?: RequestInit) => {
      sent.push([url, init?.method, JSON.parse(String(init?.body))])
      return new Response(JSON.stringify({ ...DETAIL, changed: true, cancelled: 0 }))
    }
    await actOnUser('lena-okafor', { kind: 'block', reason: 'Spam' }, fetchFn)
    await actOnUser('lena-okafor', { kind: 'unblock' }, fetchFn)
    await actOnUser('lena-okafor', { kind: 'resetUsage' }, fetchFn)
    await actOnUser('lena-okafor', { kind: 'quota', quota: null }, fetchFn)
    expect(sent).toEqual([
      ['/api/admin/users/lena-okafor/block', 'POST', { reason: 'Spam' }],
      ['/api/admin/users/lena-okafor/unblock', 'POST', {}],
      ['/api/admin/users/lena-okafor/reset-usage', 'POST', {}],
      ['/api/admin/users/lena-okafor/quota', 'PUT', { quota: null }],
    ])
  })

  it('fails on a refusal', async () => {
    await expect(
      actOnUser('lena-okafor', { kind: 'quota', quota: 300 }, answer(400)),
    ).rejects.toThrow(AdminResponseError)
  })
})
