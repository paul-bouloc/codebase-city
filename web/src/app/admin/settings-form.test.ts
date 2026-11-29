import { describe, expect, it } from 'vitest'
import { settingTexts } from '../../ui/admin/setting-rules'
import type { AdminSettings } from './admin-api'
import {
  maintenanceChanges,
  maintenanceDraft,
  refusedErrors,
  savedBody,
  wantedSettings,
} from './settings-form'

const SAVED: AdminSettings = {
  values: {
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
  },
  maintenance: { on: false, until: null },
}

const NOW = new Date(2026, 10, 29, 14, 30)

describe('the settings form', () => {
  it('saves the numbers as typed', () => {
    const texts = { ...settingTexts(SAVED.values), siteLimit: '250', unpackedGb: '3.25' }
    const wanted = wantedSettings(SAVED, texts, { on: false, time: '' }, NOW)
    expect(wanted.values.siteLimit).toBe(250)
    expect(wanted.values.unpackedGb).toBe(3.25)
    expect(wanted.maintenance).toEqual({ on: false, until: null })
  })

  it('turns a return time into the next time the clock shows it', () => {
    const wanted = wantedSettings(
      SAVED,
      settingTexts(SAVED.values),
      { on: true, time: '09:00' },
      NOW,
    )
    expect(wanted.maintenance).toEqual({
      on: true,
      until: new Date(2026, 10, 30, 9, 0).toISOString(),
    })
  })

  it('keeps a return time left as it was', () => {
    const until = new Date(2026, 10, 29, 16, 0).toISOString()
    const saved = { ...SAVED, maintenance: { on: true, until } }
    const draft = maintenanceDraft(saved, NOW)
    expect(draft).toEqual({ on: true, time: '16:00' })
    expect(maintenanceChanges(saved, draft, NOW)).toEqual([])
    expect(wantedSettings(saved, settingTexts(SAVED.values), draft, NOW).maintenance.until).toBe(
      until,
    )
  })

  it('shows a passed return time as none, kept until a time is typed again', () => {
    const until = new Date(2026, 10, 29, 9, 0).toISOString()
    const saved = { ...SAVED, maintenance: { on: true, until } }
    const draft = maintenanceDraft(saved, NOW)
    expect(draft).toEqual({ on: true, time: '' })
    expect(wantedSettings(saved, settingTexts(SAVED.values), draft, NOW).maintenance.until).toBe(
      until,
    )
    // The same time again: tomorrow, and a change the save bar shows.
    const again = { on: true, time: '09:00' }
    expect(maintenanceChanges(saved, again, NOW)).toEqual([
      { name: 'return time', before: '—', after: '09:00' },
    ])
    expect(wantedSettings(saved, settingTexts(SAVED.values), again, NOW).maintenance.until).toBe(
      new Date(2026, 10, 30, 9, 0).toISOString(),
    )
  })

  it('tells the save bar what maintenance changes', () => {
    expect(maintenanceChanges(SAVED, { on: true, time: '' }, NOW)).toEqual([
      { name: 'maintenance mode', before: 'off', after: 'on' },
    ])
    expect(maintenanceChanges(SAVED, { on: true, time: '15:00' }, NOW)).toEqual([
      { name: 'maintenance mode', before: 'off', after: 'on' },
      { name: 'return time', before: '—', after: '15:00' },
    ])
    expect(maintenanceChanges(SAVED, { on: false, time: '' }, NOW)).toEqual([])
  })

  it('saves no return time while maintenance is off, though the draft keeps it', () => {
    const until = new Date(2026, 10, 29, 16, 0).toISOString()
    const saved = { ...SAVED, maintenance: { on: true, until } }
    const off = { on: false, time: '16:00' }
    expect(maintenanceChanges(saved, off, NOW)).toEqual([
      { name: 'maintenance mode', before: 'on', after: 'off' },
    ])
    expect(wantedSettings(saved, settingTexts(SAVED.values), off, NOW).maintenance).toEqual({
      on: false,
      until: null,
    })
  })

  it('says what was saved, as the mockup does', () => {
    expect(savedBody([{ name: 'daily site limit', before: '200', after: '250' }])).toBe(
      'Daily site limit 200 → 250, from now. Logged in the audit log.',
    )
    expect(
      savedBody([
        { name: 'daily site limit', before: '200', after: '250' },
        { name: 'maintenance mode', before: 'off', after: 'on' },
      ]),
    ).toBe('2 settings changed, from now. Logged in the audit log.')
  })

  it('splits the server’s refusal between the numbers and the time', () => {
    expect(
      refusedErrors(
        {
          workers: 'Enter a number from 1 to 8.',
          maintenanceUntil: 'Enter a time within the next 24 hours.',
          colour: 'ignored',
        },
        true,
      ),
    ).toEqual({
      numbers: { workers: 'Enter a number from 1 to 8.' },
      time: 'Enter a time within the next 24 hours.',
    })
  })

  it('leaves to a toast a refusal no field can show', () => {
    expect(refusedErrors({}, true)).toBeNull()
    expect(refusedErrors({ colour: 'Unknown.' }, true)).toBeNull()
    // The return time is hidden while maintenance is off.
    expect(refusedErrors({ maintenanceUntil: 'Enter a time.' }, false)).toBeNull()
  })
})
