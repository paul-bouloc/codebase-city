import { describe, expect, it } from 'vitest'
import {
  AdminNotFoundError,
  AdminResponseError,
  type AuditFilter,
  auditUrl,
  fetchAdminMe,
  fetchAuditPage,
  readAdminMe,
  readAuditPage,
  readSettings,
  SettingsRefusedError,
  saveSettings,
} from './admin-api'

const ME = { login: 'harbor-admin', avatarUrl: null, users: 12, building: 1, cities: 40 }

const LINE = {
  id: 3,
  at: '2026-10-29T16:15:00Z',
  by: null,
  action: 'old_commit_removed',
  target: 'expressjs/express · 2d9f4a0',
  user: null,
  before: 'Stored',
  after: 'deleted',
  detail: 'limit 3',
  note: null,
}

const DEFAULTS: AuditFilter = { search: '', action: '', by: { kind: 'anyone' }, days: 7, page: 1 }

function answer(status: number, body: unknown = {}) {
  return async () => new Response(JSON.stringify(body), { status })
}

describe('readAdminMe', () => {
  it('reads who administers', () => {
    expect(readAdminMe(ME)).toEqual(ME)
  })

  it('refuses an answer of another shape', () => {
    expect(() => readAdminMe({ ...ME, users: -1 })).toThrow(AdminResponseError)
    expect(() => readAdminMe({ ...ME, avatarUrl: 3 })).toThrow(AdminResponseError)
    expect(() => readAdminMe(null)).toThrow(AdminResponseError)
  })
})

describe('readAuditPage', () => {
  const page = { total: 1, page: 1, pageSize: 25, lines: [LINE], actors: ['harbor-admin'] }

  it('reads the lines, their dates as dates', () => {
    const read = readAuditPage(page)
    expect(read.total).toBe(1)
    expect(read.actors).toEqual(['harbor-admin'])
    expect(read.lines[0]?.at.toISOString()).toBe('2026-10-29T16:15:00.000Z')
    expect(read.lines[0]?.by).toBeNull()
    expect(read.lines[0]?.detail).toBe('limit 3')
  })

  it('refuses a line or a page of another shape', () => {
    expect(() => readAuditPage({ ...page, lines: [{ ...LINE, at: 'yesterday' }] })).toThrow(
      AdminResponseError,
    )
    expect(() => readAuditPage({ ...page, lines: [{ ...LINE, note: 1 }] })).toThrow(
      AdminResponseError,
    )
    expect(() => readAuditPage({ ...page, pageSize: 0 })).toThrow(AdminResponseError)
    expect(() => readAuditPage({ ...page, actors: [1] })).toThrow(AdminResponseError)
  })
})

describe('auditUrl', () => {
  it('asks only for what differs from the defaults', () => {
    expect(auditUrl(DEFAULTS)).toBe('/api/admin/audit')
    expect(
      auditUrl({
        search: '  50% off ',
        action: 'old_commit_removed',
        by: { kind: 'login', login: 'harbor-admin' },
        days: 365,
        page: 2,
      }),
    ).toBe(
      '/api/admin/audit?search=50%25+off&action=old_commit_removed&by=harbor-admin&days=365&page=2',
    )
    expect(auditUrl({ ...DEFAULTS, by: { kind: 'system' } })).toBe('/api/admin/audit?by=%40system')
  })
})

describe('the admin routes', () => {
  it('take a 404 for an unknown route, so the page is the public 404', async () => {
    await expect(fetchAdminMe(undefined, answer(404))).rejects.toThrow(AdminNotFoundError)
    await expect(fetchAuditPage(DEFAULTS, undefined, answer(404))).rejects.toThrow(
      AdminNotFoundError,
    )
  })

  it('take any other failure as one', async () => {
    const failed = fetchAdminMe(undefined, answer(503))
    await expect(failed).rejects.toThrow(AdminResponseError)
    await expect(failed).rejects.not.toThrow(AdminNotFoundError)
  })

  it('read a good answer', async () => {
    expect(await fetchAdminMe(undefined, answer(200, ME))).toEqual(ME)
  })
})

const SETTINGS_BODY = {
  userQuota: 10,
  siteLimit: 200,
  workers: 2,
  archiveMb: 512,
  unpackedGb: 2.5,
  maxFiles: 50_000,
  keptMb: 400,
  downloadSeconds: 60,
  analysisSeconds: 180,
  commitsKept: 3,
  maintenance: { on: true, until: '2026-11-29T15:00:00Z' },
}

describe('the settings', () => {
  const settings = readSettings(SETTINGS_BODY)

  it('read in the form’s own keys', () => {
    expect(settings.values.unpackedGb).toBe(2.5)
    expect(settings.values.commitsKept).toBe(3)
    expect(settings.maintenance).toEqual({ on: true, until: '2026-11-29T15:00:00Z' })
  })

  it('refuse an answer of another shape', () => {
    expect(() => readSettings({ ...SETTINGS_BODY, workers: '2' })).toThrow(AdminResponseError)
    expect(() => readSettings({ ...SETTINGS_BODY, maintenance: null })).toThrow(AdminResponseError)
  })

  it('are put whole, as JSON', async () => {
    let sent: RequestInit | undefined
    const saved = await saveSettings(settings, async (_url, init) => {
      sent = init
      return new Response(JSON.stringify(SETTINGS_BODY), { status: 200 })
    })
    expect(saved).toEqual(settings)
    expect(sent?.method).toBe('PUT')
    expect(JSON.parse(String(sent?.body))).toEqual(SETTINGS_BODY)
  })

  it('bring back the server’s reasons when refused', async () => {
    const refused = saveSettings(
      settings,
      answer(400, { code: 'invalid_settings', fields: { workers: 'Enter a number from 1 to 8.' } }),
    )
    await expect(refused).rejects.toBeInstanceOf(SettingsRefusedError)
    await expect(refused).rejects.toMatchObject({
      fields: { workers: 'Enter a number from 1 to 8.' },
    })
    await expect(saveSettings(settings, answer(404))).rejects.toBeInstanceOf(AdminNotFoundError)
    await expect(saveSettings(settings, answer(503))).rejects.toBeInstanceOf(AdminResponseError)
  })
})
