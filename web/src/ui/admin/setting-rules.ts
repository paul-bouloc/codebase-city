// The numeric settings of the admin, their bounds and the rules between them. Values are kept as
// typed (text) until saved, so a field can hold "" or "2.5" while it is being edited.

export type SettingKey =
  | 'userQuota'
  | 'siteLimit'
  | 'workers'
  | 'archiveMb'
  | 'unpackedGb'
  | 'maxFiles'
  | 'keptMb'
  | 'downloadSeconds'
  | 'analysisSeconds'
  | 'commitsKept'

export interface SettingRule {
  key: SettingKey
  label: string
  // In a sentence: "daily site limit 200 → 250".
  name: string
  unit: string
  defaultValue: number
  min: number
  max?: number
  // Written after the default instead of the range.
  ruleText?: string
  // Accepts a fraction: "2.5" GB.
  decimal?: boolean
}

export type SettingValues = Record<SettingKey, number>
export type SettingTexts = Record<SettingKey, string>
export type SettingErrors = Partial<Record<SettingKey, string>>

// One unit for every size compared with another.
const MB_PER_GB = 1024

// A ceiling for the settings without a maximum, so that a value always reads back as typed.
const LARGEST = 1_000_000_000

export const SETTING_RULES: readonly SettingRule[] = [
  {
    key: 'userQuota',
    label: 'Analyses per user per day',
    name: 'per-user quota',
    unit: 'analyses',
    defaultValue: 10,
    min: 1,
    max: 200,
  },
  {
    key: 'siteLimit',
    label: 'Daily limit for the whole site',
    name: 'daily site limit',
    unit: 'analyses',
    defaultValue: 200,
    min: 1,
    ruleText: 'at least the per-user quota',
  },
  {
    key: 'workers',
    label: 'Parallel analyses',
    name: 'parallel analyses',
    unit: 'workers',
    defaultValue: 2,
    min: 1,
    max: 8,
  },
  {
    key: 'archiveMb',
    label: 'Max archive size',
    name: 'max archive size',
    unit: 'MB',
    defaultValue: 512,
    min: 1,
    max: 2048,
  },
  {
    key: 'unpackedGb',
    label: 'Max unpacked size',
    name: 'max unpacked size',
    unit: 'GB',
    defaultValue: 2.5,
    min: 0,
    ruleText: 'more than the archive size',
    decimal: true,
  },
  {
    key: 'maxFiles',
    label: 'Max source files',
    name: 'max source files',
    unit: 'files',
    defaultValue: 50_000,
    min: 100,
    max: 200_000,
  },
  {
    key: 'keptMb',
    label: 'Max kept source',
    name: 'max kept source',
    unit: 'MB',
    defaultValue: 400,
    min: 1,
    ruleText: 'up to the unpacked size',
  },
  {
    key: 'downloadSeconds',
    label: 'Download timeout',
    name: 'download timeout',
    unit: 's',
    defaultValue: 60,
    min: 10,
    max: 600,
  },
  {
    key: 'analysisSeconds',
    label: 'Analysis timeout',
    name: 'analysis timeout',
    unit: 's',
    defaultValue: 180,
    min: 30,
    max: 1800,
  },
  {
    key: 'commitsKept',
    label: 'Commits kept per repository',
    name: 'commits kept per repository',
    unit: 'commits',
    defaultValue: 3,
    min: 1,
    max: 10,
  },
]

// A field whose value can break another field's rule: leaving it checks that one too.
const DEPENDENTS: Partial<Record<SettingKey, SettingKey[]>> = {
  userQuota: ['siteLimit'],
  archiveMb: ['unpackedGb'],
  unpackedGb: ['keptMb'],
}

export const TEXT = {
  empty: 'Enter a number.',
  whole: 'Enter a whole number.',
  between: (min: string, max: string) => `Enter a number from ${min} to ${max}.`,
  atLeast: (min: string) => `Enter at least ${min}.`,
  moreThan: (min: string) => `Enter more than ${min}.`,
  tooLarge: 'Enter a smaller number.',
  siteLimit: 'The daily site limit must be at least the per-user quota.',
  unpacked: 'The unpacked size must be more than the archive size.',
  kept: 'The kept source must be at most the unpacked size.',
  noChanges: 'No unsaved changes',
  saved: 'All changes saved',
  unsaved: (count: number) => (count === 1 ? '1 unsaved change' : `${count} unsaved changes`),
  toFix: (count: number) =>
    count === 1
      ? '1 field needs a fix before saving.'
      : `${count} fields need a fix before saving.`,
}

export function formatNumber(value: number): string {
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

export function ruleFor(key: SettingKey): SettingRule {
  const rule = SETTING_RULES.find((item) => item.key === key)
  if (!rule) {
    throw new Error(`unknown setting ${key}`)
  }
  return rule
}

// "Default 10 analyses · 1 to 200".
export function settingHelp(rule: SettingRule): string {
  const range =
    rule.ruleText ??
    (rule.max === undefined
      ? `at least ${formatNumber(rule.min)}`
      : `${formatNumber(rule.min)} to ${formatNumber(rule.max)}`)
  return `Default ${formatNumber(rule.defaultValue)} ${rule.unit} · ${range}`
}

// Digits without a leading zero, thousands written with commas ("50,000"), and one decimal point
// where allowed.
export function parseSetting(text: string, decimal = false): number | null {
  const trimmed = text.trim()
  const pattern = decimal
    ? /^((0|[1-9]\d*)(\.\d+)?|\.\d+)$/
    : /^(0|[1-9]\d*|[1-9]\d{0,2}(,\d{3})+)$/
  if (!pattern.test(trimmed)) {
    return null
  }
  return Number(trimmed.replaceAll(',', ''))
}

function boundsError(rule: SettingRule, text: string): string | undefined {
  if (text.trim() === '') {
    return TEXT.empty
  }
  const min = formatNumber(rule.min)
  const range =
    rule.max === undefined ? TEXT.atLeast(min) : TEXT.between(min, formatNumber(rule.max))
  // A negative number is a number, below the range rather than unreadable.
  if (/^-\s*(\d|\.\d)/.test(text.trim())) {
    return rule.decimal ? TEXT.moreThan(min) : range
  }
  const value = parseSetting(text, rule.decimal)
  if (value === null) {
    return rule.decimal ? TEXT.empty : TEXT.whole
  }
  // A decimal setting is above its minimum, never equal to it: no size of 0.
  if (rule.decimal ? value <= rule.min : value < rule.min) {
    return rule.decimal ? TEXT.moreThan(min) : range
  }
  if (rule.max !== undefined && value > rule.max) {
    return range
  }
  if (value > LARGEST) {
    return TEXT.tooLarge
  }
  return undefined
}

// Every error of the form: bounds first, then the rules between fields once both sides are valid.
export function settingErrors(texts: SettingTexts): SettingErrors {
  const errors: SettingErrors = {}
  for (const rule of SETTING_RULES) {
    const error = boundsError(rule, texts[rule.key])
    if (error) {
      errors[rule.key] = error
    }
  }
  const value = (key: SettingKey) =>
    errors[key] ? null : parseSetting(texts[key], ruleFor(key).decimal)

  const quota = value('userQuota')
  const limit = value('siteLimit')
  if (quota !== null && limit !== null && limit < quota) {
    errors.siteLimit = TEXT.siteLimit
  }
  const archive = value('archiveMb')
  const unpacked = value('unpackedGb')
  if (archive !== null && unpacked !== null && unpacked * MB_PER_GB <= archive) {
    errors.unpackedGb = TEXT.unpacked
  }
  const kept = value('keptMb')
  if (unpacked !== null && kept !== null && kept > unpacked * MB_PER_GB) {
    errors.keptMb = TEXT.kept
  }
  return errors
}

// The errors on screen are a picture taken when a field is left or the form is saved, so that
// nothing new appears, and no message changes, while someone types.

// Leaving a field shows its errors and those of the fields whose rule it takes part in.
export function errorsOnLeave(
  shown: SettingErrors,
  key: SettingKey,
  errors: SettingErrors,
): SettingErrors {
  const next = { ...shown }
  for (const checked of [key, ...(DEPENDENTS[key] ?? [])]) {
    const error = errors[checked]
    if (error) {
      next[checked] = error
    } else {
      delete next[checked]
    }
  }
  return next
}

// Typing in a field only takes its error away, once the value is right.
export function errorsOnEdit(
  shown: SettingErrors,
  key: SettingKey,
  errors: SettingErrors,
): SettingErrors {
  if (!shown[key] || errors[key]) {
    return shown
  }
  const next = { ...shown }
  delete next[key]
  return next
}

// The first field to fix, in the order of the form: it takes the focus when Save is refused.
export function firstError(errors: SettingErrors): SettingKey | undefined {
  return SETTING_RULES.find((rule) => errors[rule.key])?.key
}

export function settingTexts(values: SettingValues): SettingTexts {
  const texts = {} as SettingTexts
  for (const rule of SETTING_RULES) {
    texts[rule.key] = String(values[rule.key])
  }
  return texts
}

export interface SettingChange {
  name: string
  before: string
  after: string
}

// The fields whose typed value differs from the saved one. "50,000" is not a change of 50000.
export function changedSettings(saved: SettingValues, texts: SettingTexts): SettingKey[] {
  return SETTING_RULES.filter((rule) => {
    const typed = parseSetting(texts[rule.key], rule.decimal)
    return typed === null
      ? texts[rule.key].trim() !== String(saved[rule.key])
      : typed !== saved[rule.key]
  }).map((rule) => rule.key)
}

export function settingChange(
  key: SettingKey,
  saved: SettingValues,
  texts: SettingTexts,
): SettingChange {
  const rule = ruleFor(key)
  const typed = parseSetting(texts[key], rule.decimal)
  return {
    name: rule.name,
    before: formatNumber(saved[key]),
    after: typed === null ? texts[key].trim() : formatNumber(typed),
  }
}

// The save bar's words: the change itself when there is only one.
export function unsavedSummary(changes: readonly SettingChange[]): string {
  const [only] = changes
  if (!only) {
    return TEXT.noChanges
  }
  if (changes.length > 1) {
    return TEXT.unsaved(changes.length)
  }
  return `${TEXT.unsaved(1)} · ${only.name} ${only.before} → ${only.after}`
}

export interface SaveBarInput {
  saved: SettingValues
  texts: SettingTexts
  // The errors on screen.
  shown: SettingErrors
  // Changes outside the numbers: "maintenance mode off → on".
  otherChanges?: readonly SettingChange[]
  // The last action was a save, and nothing has changed since.
  justSaved: boolean
}

export interface SaveBarState {
  message: string
  invalid: boolean
  saved: boolean
  dirty: boolean
  changed: SettingKey[]
}

// What the save bar says: a fix to make first, then the unsaved changes, then the last save.
export function saveBarState({
  saved,
  texts,
  shown,
  otherChanges = [],
  justSaved,
}: SaveBarInput): SaveBarState {
  const changed = changedSettings(saved, texts)
  const changes = [...changed.map((key) => settingChange(key, saved, texts)), ...otherChanges]
  const toFix = Object.keys(shown).length
  const dirty = changes.length > 0
  if (toFix > 0) {
    return { message: TEXT.toFix(toFix), invalid: true, saved: false, dirty, changed }
  }
  if (dirty) {
    return { message: unsavedSummary(changes), invalid: false, saved: false, dirty, changed }
  }
  return {
    message: justSaved ? TEXT.saved : TEXT.noChanges,
    invalid: false,
    saved: justSaved,
    dirty,
    changed,
  }
}
