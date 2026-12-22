import { keepPreviousData, queryOptions } from '@tanstack/react-query'
import { SETTING_RULES, type SettingValues } from '../../ui/admin/setting-rules'
import { ADMIN_KEY } from '../session/use-session'

/** Who administers, from `GET /api/admin/me`, with the numbers of the navigation. */
export interface AdminMe {
  login: string
  avatarUrl: string | null
  users: number
  building: number
  // Repositories with a stored city.
  cities: number
}

/** Who did it, in the audit log's filter. */
export type AuditBy = { kind: 'anyone' } | { kind: 'system' } | { kind: 'login'; login: string }

/** The periods the audit log lists, in days. */
export type AuditDays = 7 | 30 | 365

export interface AuditFilter {
  search: string
  // An action's code; empty for all of them.
  action: string
  by: AuditBy
  days: AuditDays
  // From 1.
  page: number
}

/** One line of the audit log. */
export interface AuditLine {
  id: number
  at: Date
  // Null for the system.
  by: string | null
  action: string
  // What it was done to, unless it is a user.
  target: string | null
  // The user it concerns: the target, or the launcher of an analysis.
  user: string | null
  before: string | null
  after: string | null
  detail: string | null
  // What the admin wrote about the user (the reason of a block).
  note: string | null
}

/** A page of the audit log, newest first. */
export interface AuditPage {
  // Lines that match the filter, on every page.
  total: number
  page: number
  pageSize: number
  lines: AuditLine[]
  // Logins that did something within the year.
  actors: string[]
}

export class AdminResponseError extends Error {}

/**
 * The admin answered as an unknown route: not an administrator, or signed out. The page is then
 * the public 404, as for any unknown address.
 */
export class AdminNotFoundError extends AdminResponseError {}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function text(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

export function fail(what: string, route: string): never {
  throw new AdminResponseError(`Unexpected ${what} from ${route}`)
}

export async function getJson(url: string, signal: AbortSignal | undefined, fetchFn: Fetch) {
  const response = await fetchFn(url, { signal, headers: { Accept: 'application/json' } })
  if (response.status === 404) {
    throw new AdminNotFoundError(`${url} answered 404`)
  }
  if (!response.ok) {
    throw new AdminResponseError(`${url} answered ${response.status}`)
  }
  return response.json() as Promise<unknown>
}

/** Checks the body of a 200 from `GET /api/admin/me`. */
export function readAdminMe(body: unknown): AdminMe {
  if (
    !isRecord(body) ||
    typeof body.login !== 'string' ||
    !text(body.avatarUrl) ||
    !count(body.users) ||
    !count(body.building) ||
    !count(body.cities)
  ) {
    fail('answer', '/api/admin/me')
  }
  return {
    login: body.login,
    avatarUrl: body.avatarUrl,
    users: body.users,
    building: body.building,
    cities: body.cities,
  }
}

export async function fetchAdminMe(signal?: AbortSignal, fetchFn: Fetch = fetch): Promise<AdminMe> {
  return readAdminMe(await getJson('/api/admin/me', signal, fetchFn))
}

/**
 * Who administers. A 404 is an answer, never asked again on its own, not even when the page
 * mounts again: a failure has its Try again.
 */
export function adminMeQuery() {
  return queryOptions({
    queryKey: [...ADMIN_KEY, 'me'],
    queryFn: ({ signal }) => fetchAdminMe(signal),
    retry: false,
    retryOnMount: false,
    networkMode: 'always',
    staleTime: 60_000,
  })
}

function readLine(value: unknown): AuditLine {
  const route = '/api/admin/audit'
  if (!isRecord(value) || !count(value.id) || typeof value.action !== 'string') {
    fail('line', route)
  }
  const { by, target, user, before, after, detail, note } = value
  if (![by, target, user, before, after, detail, note].every(text)) {
    fail('line', route)
  }
  const at = typeof value.at === 'string' ? new Date(value.at) : null
  if (!at || Number.isNaN(at.getTime())) {
    fail('date', route)
  }
  return {
    id: value.id,
    at,
    by: by as string | null,
    action: value.action,
    target: target as string | null,
    user: user as string | null,
    before: before as string | null,
    after: after as string | null,
    detail: detail as string | null,
    note: note as string | null,
  }
}

/** Checks the body of a 200 from `GET /api/admin/audit`. */
export function readAuditPage(body: unknown): AuditPage {
  const route = '/api/admin/audit'
  if (
    !isRecord(body) ||
    !count(body.total) ||
    !count(body.page) ||
    !count(body.pageSize) ||
    body.pageSize === 0
  ) {
    fail('answer', route)
  }
  const { lines, actors } = body
  if (!Array.isArray(lines)) {
    fail('lines', route)
  }
  if (!Array.isArray(actors) || !actors.every((actor) => typeof actor === 'string')) {
    fail('actors', route)
  }
  return {
    total: body.total,
    page: body.page,
    pageSize: body.pageSize,
    lines: lines.map(readLine),
    actors,
  }
}

/** The address of a page of the audit log: only what differs from the defaults. */
export function auditUrl(filter: AuditFilter): string {
  const params = new URLSearchParams()
  const search = filter.search.trim()
  if (search) {
    params.set('search', search)
  }
  if (filter.action) {
    params.set('action', filter.action)
  }
  if (filter.by.kind === 'system') {
    // No GitHub login holds an @: an account named "system" stays apart.
    params.set('by', '@system')
  } else if (filter.by.kind === 'login') {
    params.set('by', filter.by.login)
  }
  if (filter.days !== 7) {
    params.set('days', String(filter.days))
  }
  if (filter.page > 1) {
    params.set('page', String(filter.page))
  }
  const query = params.toString()
  return query ? `/api/admin/audit?${query}` : '/api/admin/audit'
}

export async function fetchAuditPage(
  filter: AuditFilter,
  signal?: AbortSignal,
  fetchFn: Fetch = fetch,
): Promise<AuditPage> {
  return readAuditPage(await getJson(auditUrl(filter), signal, fetchFn))
}

/** A page of the audit log; the page shown stays while the next one comes. */
export function auditQuery(filter: AuditFilter) {
  return queryOptions({
    queryKey: [...ADMIN_KEY, 'audit', auditUrl(filter)],
    queryFn: ({ signal }) => fetchAuditPage(filter, signal),
    retry: false,
    networkMode: 'always',
    placeholderData: keepPreviousData,
  })
}

/** The settings, from `GET /api/admin/settings`: the numbers in the form's own keys. */
export interface AdminSettings {
  values: SettingValues
  maintenance: {
    on: boolean
    // When building should be back, RFC 3339; null without a time.
    until: string | null
  }
}

/** The server refused to save: why, field by field, in the form's words. */
export class SettingsRefusedError extends AdminResponseError {
  constructor(readonly fields: Record<string, string>) {
    super('/api/admin/settings refused the settings')
  }
}

/** Checks the body of a 200 from `GET` or `PUT /api/admin/settings`. */
export function readSettings(body: unknown): AdminSettings {
  const route = '/api/admin/settings'
  if (!isRecord(body) || !isRecord(body.maintenance)) {
    fail('answer', route)
  }
  const values = {} as SettingValues
  for (const rule of SETTING_RULES) {
    const value = body[rule.key]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      fail(rule.key, route)
    }
    values[rule.key] = value
  }
  const { on, until } = body.maintenance
  if (typeof on !== 'boolean' || !text(until)) {
    fail('maintenance', route)
  }
  return { values, maintenance: { on, until } }
}

export async function fetchSettings(
  signal?: AbortSignal,
  fetchFn: Fetch = fetch,
): Promise<AdminSettings> {
  return readSettings(await getJson('/api/admin/settings', signal, fetchFn))
}

export const SETTINGS_KEY = [...ADMIN_KEY, 'settings'] as const

/** The settings in force. A failure stays, with its Try again, until asked again. */
export function settingsQuery() {
  return queryOptions({
    queryKey: SETTINGS_KEY,
    queryFn: ({ signal }) => fetchSettings(signal),
    retry: false,
    retryOnMount: false,
    networkMode: 'always',
  })
}

/** Saves every setting at once; answers the settings now in force. */
export async function saveSettings(
  settings: AdminSettings,
  fetchFn: Fetch = fetch,
): Promise<AdminSettings> {
  const response = await fetchFn('/api/admin/settings', {
    method: 'PUT',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...settings.values, maintenance: settings.maintenance }),
  })
  if (response.status === 404) {
    throw new AdminNotFoundError('/api/admin/settings answered 404')
  }
  if (response.status === 400) {
    const body: unknown = await response.json().catch(() => null)
    const fields = isRecord(body) && isRecord(body.fields) ? body.fields : {}
    throw new SettingsRefusedError(
      Object.fromEntries(
        Object.entries(fields).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      ),
    )
  }
  if (!response.ok) {
    throw new AdminResponseError(`/api/admin/settings answered ${response.status}`)
  }
  return readSettings(await response.json())
}
