import { useState } from 'react'
import { Button } from '../../src/ui/actions/Button'
import { Switch } from '../../src/ui/actions/Switch'
import { SaveBar } from '../../src/ui/admin/SaveBar'
import { SettingField } from '../../src/ui/admin/SettingField'
import {
  changedSettings,
  errorsOnEdit,
  errorsOnLeave,
  firstError,
  parseSetting,
  ruleFor,
  SETTING_RULES,
  type SettingChange,
  type SettingErrors,
  type SettingKey,
  type SettingValues,
  settingChange,
  settingErrors,
  settingHelp,
  settingTexts,
  TEXT,
  unsavedSummary,
} from '../../src/ui/admin/setting-rules'
import styles from './AdminPage.module.css'

const GROUPS: { title: string; keys: SettingKey[] }[] = [
  { title: 'Limits', keys: ['userQuota', 'siteLimit', 'workers'] },
  { title: 'Guards', keys: ['archiveMb', 'unpackedGb', 'maxFiles', 'keptMb'] },
  { title: 'Time and storage', keys: ['downloadSeconds', 'analysisSeconds', 'commitsKept'] },
]

const DEFAULTS = Object.fromEntries(
  SETTING_RULES.map((rule) => [rule.key, rule.defaultValue]),
) as SettingValues

const onOff = (on: boolean) => (on ? 'on' : 'off')

export function SettingsSection() {
  const [saved, setSaved] = useState(DEFAULTS)
  const [texts, setTexts] = useState(() => settingTexts(DEFAULTS))
  const [shown, setShown] = useState<SettingErrors>({})
  const [savedMaintenance, setSavedMaintenance] = useState(false)
  const [maintenance, setMaintenance] = useState(false)
  const [saving, setSaving] = useState(false)
  const [justSaved, setJustSaved] = useState(false)

  const errors = settingErrors(texts)
  const visible = Object.keys(shown)
  const changed = changedSettings(saved, texts)
  const changes: SettingChange[] = changed.map((key) => settingChange(key, saved, texts))
  if (maintenance !== savedMaintenance) {
    changes.push({
      name: 'maintenance mode',
      before: onOff(savedMaintenance),
      after: onOff(maintenance),
    })
  }
  const dirty = changes.length > 0
  const message =
    visible.length > 0
      ? TEXT.toFix(visible.length)
      : dirty
        ? unsavedSummary(changes)
        : justSaved
          ? TEXT.saved
          : TEXT.noChanges

  const edit = (key: SettingKey, value: string) => {
    const next = { ...texts, [key]: value }
    setShown((before) => errorsOnEdit(before, key, settingErrors(next)))
    setTexts(next)
    setJustSaved(false)
  }

  const discard = () => {
    setTexts(settingTexts(saved))
    setMaintenance(savedMaintenance)
    setShown({})
  }

  const save = () => {
    setShown(errors)
    const fix = firstError(errors)
    if (fix) {
      document.getElementById(`setting-${fix}`)?.focus()
      return
    }
    setSaving(true)
    window.setTimeout(() => {
      const next = { ...saved }
      for (const rule of SETTING_RULES) {
        next[rule.key] = parseSetting(texts[rule.key], rule.decimal) ?? saved[rule.key]
      }
      setSaved(next)
      setTexts(settingTexts(next))
      setSavedMaintenance(maintenance)
      setShown({})
      setSaving(false)
      setJustSaved(true)
    }, 800)
  }

  const showError = () => {
    const next = { ...texts, siteLimit: '8' }
    setTexts(next)
    setShown((before) => errorsOnLeave(before, 'siteLimit', settingErrors(next)))
    setJustSaved(false)
  }

  return (
    <section className={styles.section} aria-labelledby="settings-title">
      <h2 id="settings-title" className="eyebrow-mono">
        Setting fields and the save bar
      </h2>
      <div className={styles.devTools}>
        <Button size="sm" onClick={showError}>
          Daily site limit at 8
        </Button>
        <span className={styles.hint}>
          Errors show on leaving a field, and all of them on Save. Saving takes 0.8 s.
        </span>
      </div>
      <form
        className={styles.form}
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        {GROUPS.map((group) => (
          <fieldset key={group.title} className={styles.group}>
            <legend className="eyebrow-mono">{group.title}</legend>
            {group.keys.map((key) => {
              const rule = ruleFor(key)
              return (
                <SettingField
                  key={key}
                  id={`setting-${key}`}
                  label={rule.label}
                  unit={rule.unit}
                  help={settingHelp(rule)}
                  value={texts[key]}
                  onChange={(value) => edit(key, value)}
                  onLeave={() => setShown((before) => errorsOnLeave(before, key, errors))}
                  changed={changed.includes(key)}
                  error={shown[key]}
                  decimal={rule.decimal}
                />
              )
            })}
          </fieldset>
        ))}
        <fieldset className={styles.group}>
          <legend className="eyebrow-mono">Maintenance</legend>
          <div className={styles.row}>
            <span id="setting-maintenance" className={styles.hint}>
              Maintenance mode
            </span>
            <Switch
              size="sm"
              checked={maintenance}
              onChange={(on) => {
                setMaintenance(on)
                setJustSaved(false)
              }}
              labelledBy="setting-maintenance"
              describedBy="setting-maintenance-state"
            />
            <span id="setting-maintenance-state" className={styles.hint}>
              {maintenance ? 'On · shown to everyone who tries to build' : 'Off'}
            </span>
          </div>
        </fieldset>
        <SaveBar
          message={message}
          invalid={visible.length > 0}
          saved={message === TEXT.saved}
          dirty={dirty}
          saving={saving}
          onDiscard={discard}
          onSave={save}
        />
      </form>
    </section>
  )
}
