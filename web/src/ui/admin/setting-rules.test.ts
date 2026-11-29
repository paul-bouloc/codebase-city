import { describe, expect, it } from 'vitest'
import {
  changedSettings,
  errorsOnEdit,
  errorsOnLeave,
  firstError,
  parseSetting,
  ruleFor,
  SETTING_RULES,
  type SettingKey,
  type SettingTexts,
  type SettingValues,
  saveBarState,
  settingChange,
  settingErrors,
  settingHelp,
  settingTexts,
  TEXT,
  unsavedSummary,
} from './setting-rules'

const DEFAULTS = Object.fromEntries(
  SETTING_RULES.map((rule) => [rule.key, rule.defaultValue]),
) as SettingValues

const texts = (changes: Partial<SettingTexts> = {}): SettingTexts => ({
  ...settingTexts(DEFAULTS),
  ...changes,
})

describe('settingHelp', () => {
  it('gives the default, then the range or the rule', () => {
    expect(settingHelp(ruleFor('userQuota'))).toBe('Default 10 analyses · 1 to 200')
    expect(settingHelp(ruleFor('archiveMb'))).toBe('Default 512 MB · 1 to 2,048')
    expect(settingHelp(ruleFor('maxFiles'))).toBe('Default 50,000 files · 100 to 200,000')
    expect(settingHelp(ruleFor('siteLimit'))).toBe(
      'Default 200 analyses · at least the per-user quota',
    )
    expect(settingHelp(ruleFor('unpackedGb'))).toBe('Default 2.5 GB · more than the archive size')
  })
})

describe('parseSetting', () => {
  it('reads whole numbers, with or without thousands commas', () => {
    expect(parseSetting('250')).toBe(250)
    expect(parseSetting(' 50,000 ')).toBe(50_000)
    expect(parseSetting('5,00')).toBeNull()
    expect(parseSetting('0,100')).toBeNull()
    expect(parseSetting('007')).toBeNull()
    expect(parseSetting('0')).toBe(0)
    expect(parseSetting('2.5')).toBeNull()
    expect(parseSetting('-3')).toBeNull()
    expect(parseSetting('')).toBeNull()
  })

  it('reads a fraction only where it is allowed', () => {
    expect(parseSetting('2.5', true)).toBe(2.5)
    expect(parseSetting('.5', true)).toBe(0.5)
    expect(parseSetting('2,5', true)).toBeNull()
    expect(parseSetting('2.', true)).toBeNull()
    expect(parseSetting('0.5', true)).toBe(0.5)
    expect(parseSetting('02.5', true)).toBeNull()
  })
})

// The table of the specification, written out again rather than read from the rules.
const SPEC: { key: SettingKey; defaultValue: number; min?: number; max?: number }[] = [
  { key: 'userQuota', defaultValue: 10, min: 1, max: 200 },
  { key: 'siteLimit', defaultValue: 200 },
  { key: 'workers', defaultValue: 2, min: 1, max: 8 },
  { key: 'archiveMb', defaultValue: 512, min: 1, max: 2048 },
  { key: 'unpackedGb', defaultValue: 2.5 },
  { key: 'maxFiles', defaultValue: 50_000, min: 100, max: 200_000 },
  { key: 'keptMb', defaultValue: 400 },
  { key: 'downloadSeconds', defaultValue: 60, min: 10, max: 600 },
  { key: 'analysisSeconds', defaultValue: 180, min: 30, max: 1800 },
  { key: 'commitsKept', defaultValue: 3, min: 1, max: 10 },
]

describe('the bounds of the specification', () => {
  it('covers every setting, with its default', () => {
    expect(SETTING_RULES.map((rule) => rule.key)).toEqual(SPEC.map((row) => row.key))
    for (const row of SPEC) {
      expect(ruleFor(row.key).defaultValue, row.key).toBe(row.defaultValue)
    }
  })

  for (const { key, min, max } of SPEC) {
    if (min === undefined || max === undefined) {
      continue
    }
    it(`holds ${key} from ${min} to ${max}, both included`, () => {
      const error = (value: number) => settingErrors(texts({ [key]: String(value) }))[key]
      expect(error(min - 1), 'below').toBeDefined()
      expect(error(min), 'min').toBeUndefined()
      expect(error(max), 'max').toBeUndefined()
      expect(error(max + 1), 'above').toBeDefined()
    })
  }
})

describe('settingErrors', () => {
  it('finds nothing in the defaults', () => {
    expect(settingErrors(texts())).toEqual({})
  })

  it('holds each field to its bounds, both ends included', () => {
    expect(settingErrors(texts({ userQuota: '1', workers: '8' }))).toEqual({})
    expect(settingErrors(texts({ userQuota: '0' })).userQuota).toBe('Enter a number from 1 to 200.')
    expect(settingErrors(texts({ workers: '9' })).workers).toBe('Enter a number from 1 to 8.')
    expect(settingErrors(texts({ maxFiles: '200,001' })).maxFiles).toBe(
      'Enter a number from 100 to 200,000.',
    )
    expect(settingErrors(texts({ siteLimit: '0' })).siteLimit).toBe('Enter at least 1.')
    expect(settingErrors(texts({ unpackedGb: '0' })).unpackedGb).toBe('Enter more than 0.')
  })

  it('treats a negative number as below the range', () => {
    expect(settingErrors(texts({ userQuota: '-5' })).userQuota).toBe(
      'Enter a number from 1 to 200.',
    )
    expect(settingErrors(texts({ siteLimit: '-5' })).siteLimit).toBe('Enter at least 1.')
    expect(settingErrors(texts({ unpackedGb: '-2.5' })).unpackedGb).toBe('Enter more than 0.')
  })

  it('refuses a value too large to read back as typed', () => {
    expect(settingErrors(texts({ siteLimit: '1000000000000000000000' })).siteLimit).toBe(
      TEXT.tooLarge,
    )
    expect(settingErrors(texts({ unpackedGb: '9999999999' })).unpackedGb).toBe(TEXT.tooLarge)
    expect(settingErrors(texts({ siteLimit: '1,000,000,000' }))).toEqual({})
  })

  it('asks for a number, a whole one where it must be', () => {
    expect(settingErrors(texts({ downloadSeconds: '' })).downloadSeconds).toBe(TEXT.empty)
    expect(settingErrors(texts({ downloadSeconds: '1.5' })).downloadSeconds).toBe(TEXT.whole)
    expect(settingErrors(texts({ unpackedGb: 'abc' })).unpackedGb).toBe(TEXT.empty)
  })

  it('keeps the site limit at least the per-user quota', () => {
    const errors = settingErrors(texts({ siteLimit: '8' }))
    expect(errors).toEqual({ siteLimit: TEXT.siteLimit })
    expect(settingErrors(texts({ siteLimit: '10' }))).toEqual({})
    // Raising the quota above the limit breaks the limit's rule, not the quota's.
    expect(settingErrors(texts({ userQuota: '150', siteLimit: '100' }))).toEqual({
      siteLimit: TEXT.siteLimit,
    })
  })

  it('keeps the unpacked size above the archive size, across units', () => {
    expect(settingErrors(texts({ archiveMb: '2048', unpackedGb: '2' }))).toEqual({
      unpackedGb: TEXT.unpacked,
    })
    expect(settingErrors(texts({ archiveMb: '2048', unpackedGb: '2.01', keptMb: '400' }))).toEqual(
      {},
    )
  })

  it('keeps the kept source at most the unpacked size', () => {
    expect(settingErrors(texts({ unpackedGb: '1', keptMb: '1024' }))).toEqual({})
    expect(settingErrors(texts({ unpackedGb: '1', keptMb: '1025' }))).toEqual({
      keptMb: TEXT.kept,
    })
  })

  it('checks a rule between fields only once both sides are valid', () => {
    expect(settingErrors(texts({ userQuota: '500', siteLimit: '8' }))).toEqual({
      userQuota: 'Enter a number from 1 to 200.',
    })
    expect(settingErrors(texts({ unpackedGb: '', keptMb: '99999' }))).toEqual({
      unpackedGb: TEXT.empty,
    })
  })
})

describe('errors on screen', () => {
  const broken = settingErrors(texts({ userQuota: '150', siteLimit: '100' }))

  it('shows on leaving a field its errors and those of the fields that depend on it', () => {
    expect(errorsOnLeave({}, 'userQuota', broken)).toEqual({ siteLimit: TEXT.siteLimit })
    expect(errorsOnLeave({}, 'workers', broken)).toEqual({})
  })

  it('takes an error away on leaving once it is fixed', () => {
    const fixed = settingErrors(texts({ userQuota: '50', siteLimit: '100' }))
    expect(errorsOnLeave({ siteLimit: TEXT.siteLimit }, 'userQuota', fixed)).toEqual({})
  })

  it('shows nothing new while a field is typed in, even in another field', () => {
    const shown = { workers: 'Enter a number from 1 to 8.' }
    expect(errorsOnEdit(shown, 'userQuota', broken)).toBe(shown)
    expect(errorsOnEdit({}, 'siteLimit', broken)).toEqual({})
  })

  it('keeps the message of a shown error as it was until the field is left', () => {
    const shown = { userQuota: 'Enter a whole number.' }
    const now = settingErrors(texts({ userQuota: '9999' }))
    expect(errorsOnEdit(shown, 'userQuota', now)).toEqual(shown)
  })

  it('takes an error away as soon as the value is right', () => {
    const shown = { userQuota: 'Enter a whole number.', workers: 'Enter a number from 1 to 8.' }
    expect(errorsOnEdit(shown, 'userQuota', settingErrors(texts({ workers: '9' })))).toEqual({
      workers: 'Enter a number from 1 to 8.',
    })
  })

  it('finds the first field to fix in the order of the form', () => {
    expect(firstError({ keptMb: TEXT.kept, siteLimit: TEXT.siteLimit })).toBe('siteLimit')
    expect(firstError({})).toBeUndefined()
  })
})

describe('unsaved changes', () => {
  it('compares numbers, not texts', () => {
    expect(changedSettings(DEFAULTS, texts({ maxFiles: '50,000' }))).toEqual([])
    expect(changedSettings(DEFAULTS, texts({ siteLimit: '250', workers: ' 2 ' }))).toEqual([
      'siteLimit',
    ])
    expect(changedSettings(DEFAULTS, texts({ workers: '' }))).toEqual(['workers'])
  })

  it('names the only change, and counts several', () => {
    expect(unsavedSummary([])).toBe('No unsaved changes')
    const limit = settingChange('siteLimit', DEFAULTS, texts({ siteLimit: '250' }))
    expect(unsavedSummary([limit])).toBe('1 unsaved change · daily site limit 200 → 250')
    expect(unsavedSummary([{ name: 'maintenance mode', before: 'off', after: 'on' }])).toBe(
      '1 unsaved change · maintenance mode off → on',
    )
    expect(unsavedSummary([limit, limit])).toBe('2 unsaved changes')
  })

  it('counts the fields left to fix', () => {
    expect(TEXT.toFix(1)).toBe('1 field needs a fix before saving.')
    expect(TEXT.toFix(2)).toBe('2 fields need a fix before saving.')
  })
})

describe('saveBarState', () => {
  const MAINTENANCE = { name: 'maintenance mode', before: 'off', after: 'on' }

  it('says nothing changed, or that the last save is done', () => {
    const base = { saved: DEFAULTS, texts: texts(), shown: {} }
    expect(saveBarState({ ...base, justSaved: false })).toEqual({
      message: 'No unsaved changes',
      invalid: false,
      saved: false,
      dirty: false,
      changed: [],
    })
    expect(saveBarState({ ...base, justSaved: true })).toMatchObject({
      message: 'All changes saved',
      saved: true,
    })
  })

  it('names the changes, numbers and others alike', () => {
    expect(
      saveBarState({
        saved: DEFAULTS,
        texts: texts(),
        shown: {},
        otherChanges: [MAINTENANCE],
        justSaved: true,
      }),
    ).toMatchObject({
      message: '1 unsaved change · maintenance mode off → on',
      dirty: true,
      saved: false,
    })
    expect(
      saveBarState({
        saved: DEFAULTS,
        texts: texts({ siteLimit: '250' }),
        shown: {},
        otherChanges: [MAINTENANCE],
        justSaved: false,
      }),
    ).toMatchObject({ message: '2 unsaved changes', changed: ['siteLimit'] })
  })

  it('puts the fixes to make first, counting only the errors on screen', () => {
    const typed = texts({ siteLimit: '8', workers: '99' })
    expect(
      saveBarState({
        saved: DEFAULTS,
        texts: typed,
        shown: { siteLimit: TEXT.siteLimit },
        justSaved: false,
      }),
    ).toMatchObject({ message: '1 field needs a fix before saving.', invalid: true, dirty: true })
    expect(
      saveBarState({ saved: DEFAULTS, texts: typed, shown: {}, justSaved: false }),
    ).toMatchObject({
      message: '2 unsaved changes',
      invalid: false,
    })
  })
})
