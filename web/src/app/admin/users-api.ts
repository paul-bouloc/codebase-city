import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import { ADMIN_KEY } from '../session/use-session'
import {
  AdminNotFoundError,
  AdminResponseError,
  count,
  type Fetch,
  fail,
  getJson,
  isRecord,
  text,
} from './admin-api'

/** A user as the admin's table shows them. */
export interface AdminUser {
  login: string
  githubId: number
  avatarUrl: string | null
  signedUpAt: Date
  lastSeenAt: Date
  // Units of today's quota used, and the quota.
  today: number
  limit: number
  // Their own quota; null takes the default of the settings.
  customQuota: number | null
  // Analyses launched, and their processor time, over the last 90 days.
  total: number
  cpuMs: number
  blocked: boolean
}

export type UserStatusFilter = 'all' | 'active' | 'blocked'

export type UserSort =
  | 'login'
  | 'signedUp'
  | 'lastSeen'
  | 'today'
  | 'total'
  | 'cpu'
  | 'quota'
  | 'status'

export interface UsersFilter {
  search: string
  status: UserStatusFilter
  sort: UserSort
  descending: boolean
  // From 1.
  page: number
}

export interface UsersList {
  total: number
  page: number
  pageSize: number
  users: AdminUser[]
}

/** Who blocked a user, when, and why. */
export interface UserBlock {
  at: Date
  // Null once the line of the log is gone (kept a year).
  by: string | null
  reason: string | null
}

/** One user's page. */
export interface UserDetail {
  user: AdminUser
  // The quota of the settings, which a user without their own takes.
  defaultQuota: number
  block: UserBlock | null
}

/** The user after an action: whether anything changed, and the analyses a block cancelled. */
export interface UserActed extends UserDetail {
  changed: boolean
  cancelled: number
}

export type UserAnalysisState = 'queued' | 'building' | 'done' | 'failed' | 'cancelled'

/** One analysis a user launched. */
export interface UserAnalysis {
  id: number
  repo: string
  sha: string
  queuedAt: Date
  state: UserAnalysisState
  // Its failure code.
  error: string | null
  durationMs: number | null
  cost: number
  // False for an admin's retry: free for them, counted for the site.
  charged: boolean
}

export interface UserHistory {
  total: number
  page: number
  pageSize: number
  analyses: UserAnalysis[]
}

/** No user has this login, nor this GitHub id. */
export class UserNotFoundError extends AdminResponseError {}

const STATES: readonly UserAnalysisState[] = ['queued', 'building', 'done', 'failed', 'cancelled']

function date(value: unknown, route: string): Date {
  const parsed = typeof value === 'string' ? new Date(value) : null
  if (!parsed || Number.isNaN(parsed.getTime())) {
    fail('date', route)
  }
  return parsed
}

function readUser(value: unknown, route: string): AdminUser {
  if (
    !isRecord(value) ||
    typeof value.login !== 'string' ||
    !count(value.githubId) ||
    !text(value.avatarUrl) ||
    !count(value.today) ||
    !count(value.limit) ||
    !(value.customQuota === null || count(value.customQuota)) ||
    !count(value.total) ||
    !count(value.cpuMs) ||
    typeof value.blocked !== 'boolean'
  ) {
    fail('user', route)
  }
  return {
    login: value.login,
    githubId: value.githubId,
    avatarUrl: value.avatarUrl,
    signedUpAt: date(value.signedUpAt, route),
    lastSeenAt: date(value.lastSeenAt, route),
    today: value.today,
    limit: value.limit,
    customQuota: value.customQuota as number | null,
    total: value.total,
    cpuMs: value.cpuMs,
    blocked: value.blocked,
  }
}

function readPaging(body: unknown, route: string) {
  if (
    !isRecord(body) ||
    !count(body.total) ||
    !count(body.page) ||
    !count(body.pageSize) ||
    body.pageSize === 0
  ) {
    fail('answer', route)
  }
  return body
}

/** Checks the body of a 200 from `GET /api/admin/users`. */
export function readUsersPage(body: unknown): UsersList {
  const route = '/api/admin/users'
  const page = readPaging(body, route)
  if (!Array.isArray(page.users)) {
    fail('users', route)
  }
  return {
    total: page.total as number,
    page: page.page as number,
    pageSize: page.pageSize as number,
    users: page.users.map((user) => readUser(user, route)),
  }
}

/** Checks the body of a 200 from `GET /api/admin/users/{login}`. */
export function readUserDetail(body: unknown): UserDetail {
  const route = '/api/admin/users/{login}'
  if (!isRecord(body) || !count(body.defaultQuota)) {
    fail('answer', route)
  }
  let block: UserBlock | null = null
  if (body.block !== null) {
    const value = body.block
    if (!isRecord(value) || !text(value.by) || !text(value.reason)) {
      fail('block', route)
    }
    block = {
      at: date(value.at, route),
      by: value.by as string | null,
      reason: value.reason as string | null,
    }
  }
  return { user: readUser(body.user, route), defaultQuota: body.defaultQuota, block }
}

/** Checks the body of a 200 from an action on a user. */
export function readUserActed(body: unknown): UserActed {
  if (!isRecord(body) || typeof body.changed !== 'boolean' || !count(body.cancelled)) {
    fail('answer', 'an action on a user')
  }
  return { ...readUserDetail(body), changed: body.changed, cancelled: body.cancelled }
}

/** Checks the body of a 200 from `GET /api/admin/users/{login}/analyses`. */
export function readUserHistory(body: unknown): UserHistory {
  const route = '/api/admin/users/{login}/analyses'
  const page = readPaging(body, route)
  if (!Array.isArray(page.analyses)) {
    fail('analyses', route)
  }
  return {
    total: page.total as number,
    page: page.page as number,
    pageSize: page.pageSize as number,
    analyses: page.analyses.map((value: unknown) => {
      if (
        !isRecord(value) ||
        !count(value.id) ||
        typeof value.repo !== 'string' ||
        typeof value.sha !== 'string' ||
        !STATES.includes(value.state as UserAnalysisState) ||
        !text(value.error) ||
        !(value.durationMs === null || count(value.durationMs)) ||
        !count(value.cost) ||
        typeof value.charged !== 'boolean'
      ) {
        fail('analysis', route)
      }
      return {
        id: value.id,
        repo: value.repo,
        sha: value.sha,
        queuedAt: date(value.queuedAt, route),
        state: value.state as UserAnalysisState,
        error: value.error as string | null,
        durationMs: value.durationMs as number | null,
        cost: value.cost,
        charged: value.charged,
      }
    }),
  }
}

/** The address of a page of users: only what differs from the defaults. */
export function usersUrl(filter: UsersFilter): string {
  const params = new URLSearchParams()
  const search = filter.search.trim()
  if (search) {
    params.set('search', search)
  }
  if (filter.status !== 'all') {
    params.set('status', filter.status)
  }
  if (filter.sort !== 'today') {
    params.set('sort', filter.sort)
  }
  if (!filter.descending) {
    params.set('order', 'asc')
  }
  if (filter.page > 1) {
    params.set('page', String(filter.page))
  }
  const query = params.toString()
  return query ? `/api/admin/users?${query}` : '/api/admin/users'
}

/** The address of a user's page. */
export function userHref(login: string): string {
  return `/admin/users/${encodeURIComponent(login)}`
}

export function githubHref(login: string): string {
  return `https://github.com/${encodeURIComponent(login)}`
}

/** The address of a user: `/api/admin/users/{login}`, then `suffix`. */
export function userUrl(login: string, suffix = ''): string {
  return `/api/admin/users/${encodeURIComponent(login)}${suffix}`
}

export const USERS_KEY = [...ADMIN_KEY, 'users'] as const

/** A page of users; the page shown stays while the next one comes. */
export function usersQuery(filter: UsersFilter, fetchFn: Fetch = fetch) {
  return queryOptions({
    queryKey: [...USERS_KEY, 'list', usersUrl(filter)],
    queryFn: async ({ signal }) => readUsersPage(await getJson(usersUrl(filter), signal, fetchFn)),
    retry: false,
    networkMode: 'always',
    placeholderData: keepPreviousData,
  })
}

/** Reads an answer about one user: a 404 that names no such user is not the admin's 404. */
async function userAnswer(url: string, response: Response): Promise<unknown> {
  if (response.status === 404) {
    const body: unknown = await response.json().catch(() => null)
    if (isRecord(body) && body.code === 'no_such_user') {
      throw new UserNotFoundError(`${url}: no such user`)
    }
    throw new AdminNotFoundError(`${url} answered 404`)
  }
  if (!response.ok) {
    throw new AdminResponseError(`${url} answered ${response.status}`)
  }
  return response.json()
}

export function userKey(login: string) {
  return [...USERS_KEY, 'user', login.toLowerCase()] as const
}

/** One user's page. An unknown login is an answer, never asked again on its own. */
export function userQuery(login: string, fetchFn: Fetch = fetch) {
  return queryOptions({
    queryKey: userKey(login),
    queryFn: async ({ signal }) => {
      const url = userUrl(login)
      const response = await fetchFn(url, { signal, headers: { Accept: 'application/json' } })
      return readUserDetail(await userAnswer(url, response))
    },
    retry: false,
    retryOnMount: false,
    networkMode: 'always',
  })
}

/** A page of a user's analyses, newest first. */
export function userHistoryQuery(login: string, page: number, fetchFn: Fetch = fetch) {
  const url = userUrl(login, page > 1 ? `/analyses?page=${page}` : '/analyses')
  return queryOptions({
    queryKey: [...userKey(login), 'analyses', page],
    queryFn: async ({ signal }) => readUserHistory(await getJson(url, signal, fetchFn)),
    retry: false,
    networkMode: 'always',
    placeholderData: keepPreviousData,
  })
}

/** What the admin does to a user. */
export type UserAction =
  | { kind: 'block'; reason: string }
  | { kind: 'unblock' }
  | { kind: 'resetUsage' }
  | { kind: 'quota'; quota: number | null }

/** Does `action` to `login`; answers the user as they are now. */
export async function actOnUser(
  login: string,
  action: UserAction,
  fetchFn: Fetch = fetch,
): Promise<UserActed> {
  const [method, suffix, body] =
    action.kind === 'block'
      ? ['POST', '/block', { reason: action.reason }]
      : action.kind === 'unblock'
        ? ['POST', '/unblock', {}]
        : action.kind === 'resetUsage'
          ? ['POST', '/reset-usage', {}]
          : ['PUT', '/quota', { quota: action.quota }]
  const url = userUrl(login, suffix)
  const response = await fetchFn(url, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return readUserActed(await userAnswer(url, response))
}
