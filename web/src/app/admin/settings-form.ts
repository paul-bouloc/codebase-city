import {
  parseSetting,
  SETTING_RULES,
  type SettingChange,
  type SettingErrors,
  type SettingKey,
  type SettingTexts,
} from '../../ui/admin/setting-rules'
import type { AdminSettings } from './admin-api'
import { clockTime, nextAt } from './return-time'

/** Maintenance as the form holds it: the switch, and the return time as typed ("15:00" or ""). */
export interface MaintenanceDraft {
  on: boolean
  time: string
}

export function maintenanceDraft(settings: AdminSettings): MaintenanceDraft {
  const { on, until } = settings.maintenance
  return { on, time: on && until ? clockTime(until) : '' }
}

const onOff = (on: boolean) => (on ? 'on' : 'off')

/** The maintenance changes for the save bar: "maintenance mode off → on", "return time — → 15:00". */
export function maintenanceChanges(saved: AdminSettings, draft: MaintenanceDraft): SettingChange[] {
  const before = maintenanceDraft(saved)
  const changes: SettingChange[] = []
  if (before.on !== draft.on) {
    changes.push({ name: 'maintenance mode', before: onOff(before.on), after: onOff(draft.on) })
  }
  if (draft.on && before.time !== draft.time) {
    changes.push({ name: 'return time', before: before.time || '—', after: draft.time || '—' })
  }
  return changes
}

/**
 * What to save: the numbers as typed (all valid by now), and the return time as the next time the
 * admin's clock shows it. A time left as it was keeps its instant, even once passed.
 */
export function wantedSettings(
  saved: AdminSettings,
  texts: SettingTexts,
  draft: MaintenanceDraft,
  now: Date,
): AdminSettings {
  const values = { ...saved.values }
  for (const rule of SETTING_RULES) {
    values[rule.key] = parseSetting(texts[rule.key], rule.decimal) ?? saved.values[rule.key]
  }
  const kept = maintenanceDraft(saved)
  let until: string | null = null
  if (draft.on && draft.time) {
    until = kept.on && kept.time === draft.time ? saved.maintenance.until : nextAt(draft.time, now)
  }
  return { values, maintenance: { on: draft.on, until } }
}

/** "Daily site limit 200 → 250, from now. Logged in the audit log." */
export function savedBody(changes: readonly SettingChange[]): string {
  const [only] = changes
  const what =
    changes.length === 1 && only
      ? `${only.name.charAt(0).toUpperCase()}${only.name.slice(1)} ${only.before} → ${only.after}`
      : `${changes.length} settings changed`
  return `${what}, from now. Logged in the audit log.`
}

/**
 * The server's refusal, split between the numbers and the return time, when the form can show it
 * under a field: null otherwise, for a refusal of the whole or of a field not on the form.
 */
export function refusedErrors(
  fields: Record<string, string>,
  timeShown: boolean,
): { numbers: SettingErrors; time?: string } | null {
  const numbers: SettingErrors = {}
  for (const rule of SETTING_RULES) {
    const error = fields[rule.key]
    if (error) {
      numbers[rule.key as SettingKey] = error
    }
  }
  const time = timeShown ? fields.maintenanceUntil : undefined
  if (Object.keys(numbers).length === 0 && !time) {
    return null
  }
  return { numbers, time }
}
