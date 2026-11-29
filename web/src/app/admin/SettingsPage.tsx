import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Button } from '../../ui/actions/Button'
import { Switch } from '../../ui/actions/Switch'
import { SaveBar } from '../../ui/admin/SaveBar'
import { SettingField } from '../../ui/admin/SettingField'
import {
  errorsOnEdit,
  errorsOnLeave,
  firstError,
  ruleFor,
  type SettingChange,
  type SettingErrors,
  type SettingKey,
  saveBarState,
  settingChange,
  settingErrors,
  settingHelp,
  settingTexts,
} from '../../ui/admin/setting-rules'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { useToast } from '../../ui/feedback/use-toast'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import styles from './AdminPage.module.css'
import {
  type AdminSettings,
  SETTINGS_KEY,
  SettingsRefusedError,
  saveSettings,
  settingsQuery,
} from './admin-api'
import formStyles from './SettingsPage.module.css'
import {
  type MaintenanceDraft,
  maintenanceChanges,
  maintenanceDraft,
  refusedErrors,
  savedBody,
  wantedSettings,
} from './settings-form'

const TEXT = {
  tab: 'Settings · Admin',
  title: 'Settings',
  subtitle: 'Limits and guards apply to new analyses only',
  maintenanceGroup: 'Maintenance',
  maintenance: 'Maintenance mode',
  on: 'On · shown to everyone who tries to build',
  off: 'Off',
  maintenanceHelp: 'Default off. Building pauses; viewing stays on.',
  back: 'Back around',
  backHelp: 'Optional · shown on each visitor’s clock',
  saved: 'Settings saved',
  saveFailed: 'Settings couldn’t be saved',
  nothingChanged: 'Nothing was changed. Try again in a moment.',
  loadFailed: 'The settings couldn’t be loaded.',
  tryAgain: 'Try again',
}

const GROUPS: { title: string; keys: SettingKey[] }[] = [
  { title: 'Limits', keys: ['userQuota', 'siteLimit', 'workers'] },
  { title: 'Guards', keys: ['archiveMb', 'unpackedGb', 'maxFiles', 'keptMb'] },
  { title: 'Time and storage', keys: ['downloadSeconds', 'analysisSeconds', 'commitsKept'] },
]

const RETURN_ID = 'setting-returnTime'

/** Limits, guards, timeouts and maintenance, saved together and applied to new analyses. */
export function SettingsPage() {
  usePageTitle(pageTitle(TEXT.tab))
  const heading = usePageFocus<HTMLHeadingElement>()
  const settings = useQuery(settingsQuery())
  return (
    <>
      <header className={styles.header}>
        <h1 ref={heading} tabIndex={-1} className={styles.title}>
          {TEXT.title}
        </h1>
        <p className={styles.subtitle}>{TEXT.subtitle}</p>
      </header>
      {settings.data ? (
        <SettingsForm initial={settings.data} />
      ) : settings.isError ? (
        <InlineAlert
          tone="error"
          title={TEXT.loadFailed}
          action={
            <Button size="sm" loading={settings.isFetching} onClick={() => void settings.refetch()}>
              {TEXT.tryAgain}
            </Button>
          }
        >
          {TEXT.nothingChanged}
        </InlineAlert>
      ) : (
        <div className={formStyles.waiting} aria-busy="true" />
      )}
    </>
  )
}

interface SettingsFormProps {
  initial: AdminSettings
  // Fixed by tests.
  now?: () => Date
}

export function SettingsForm({ initial, now = () => new Date() }: SettingsFormProps) {
  const client = useQueryClient()
  const toast = useToast()
  const [saved, setSaved] = useState(initial)
  const [texts, setTexts] = useState(() => settingTexts(initial.values))
  const [shown, setShown] = useState<SettingErrors>({})
  const [draft, setDraft] = useState<MaintenanceDraft>(() => maintenanceDraft(initial, now()))
  const [timeError, setTimeError] = useState<string>()
  const [justSaved, setJustSaved] = useState(false)

  const errors = settingErrors(texts)
  const otherChanges = maintenanceChanges(saved, draft, now())
  const bar = saveBarState({
    saved: saved.values,
    texts,
    // The return time's error counts among the fields to fix.
    shown: timeError ? ({ ...shown, returnTime: timeError } as SettingErrors) : shown,
    otherChanges,
    justSaved,
  })

  const save = useMutation({
    // The changes are taken as Save is pressed, for the toast.
    mutationFn: ({ wanted }: { wanted: AdminSettings; changes: SettingChange[] }) =>
      saveSettings(wanted),
    onSuccess: (next, { changes }) => {
      client.setQueryData(SETTINGS_KEY, next)
      setSaved(next)
      setTexts(settingTexts(next.values))
      setDraft(maintenanceDraft(next, now()))
      setShown({})
      setTimeError(undefined)
      setJustSaved(true)
      toast.show({ tone: 'success', title: TEXT.saved, body: savedBody(changes) })
    },
    onError: (error) => {
      const refused =
        error instanceof SettingsRefusedError ? refusedErrors(error.fields, draft.on) : null
      if (refused) {
        setShown(refused.numbers)
        setTimeError(refused.time)
        const fix = firstError(refused.numbers)
        document.getElementById(fix ? `setting-${fix}` : RETURN_ID)?.focus()
        return
      }
      toast.show({ tone: 'error', title: TEXT.saveFailed, body: TEXT.nothingChanged })
    },
  })

  const edit = (key: SettingKey, value: string) => {
    const next = { ...texts, [key]: value }
    setShown((before) => errorsOnEdit(before, key, settingErrors(next)))
    setTexts(next)
    setJustSaved(false)
  }

  const editDraft = (next: MaintenanceDraft) => {
    setDraft(next)
    setTimeError(undefined)
    setJustSaved(false)
  }

  const discard = () => {
    setTexts(settingTexts(saved.values))
    setDraft(maintenanceDraft(saved, now()))
    setShown({})
    setTimeError(undefined)
  }

  const submit = () => {
    setShown(errors)
    const fix = firstError(errors)
    if (fix) {
      document.getElementById(`setting-${fix}`)?.focus()
      return
    }
    save.mutate({
      wanted: wantedSettings(saved, texts, draft, now()),
      changes: [
        ...bar.changed.map((key) => settingChange(key, saved.values, texts)),
        ...otherChanges,
      ],
    })
  }

  return (
    <div className={formStyles.form}>
      {GROUPS.map((group) => (
        <fieldset key={group.title} className={formStyles.group}>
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
                changed={bar.changed.includes(key)}
                error={shown[key]}
                decimal={rule.decimal}
                readOnly={save.isPending}
              />
            )
          })}
        </fieldset>
      ))}
      <fieldset className={formStyles.group}>
        <legend className="eyebrow-mono">{TEXT.maintenanceGroup}</legend>
        <div className={formStyles.switchRow}>
          <span id="setting-maintenance" className={formStyles.label}>
            {TEXT.maintenance}
          </span>
          <div className={formStyles.switchCell}>
            <Switch
              size="sm"
              checked={draft.on}
              // The time stays while switched off and back on; it is saved only while on.
              onChange={(on) => editDraft({ ...draft, on })}
              labelledBy="setting-maintenance"
              describedBy="setting-maintenance-state setting-maintenance-help"
            />
            <span id="setting-maintenance-state" className={formStyles.state}>
              {draft.on ? TEXT.on : TEXT.off}
            </span>
          </div>
          <p id="setting-maintenance-help" className={formStyles.help}>
            {TEXT.maintenanceHelp}
            {otherChanges.some((change) => change.name === 'maintenance mode') && ' · changed'}
          </p>
        </div>
        {draft.on && (
          <SettingField
            id={RETURN_ID}
            label={TEXT.back}
            help={TEXT.backHelp}
            value={draft.time}
            onChange={(time) => editDraft({ ...draft, time })}
            onLeave={() => {}}
            changed={otherChanges.some((change) => change.name === 'return time')}
            error={timeError}
            time
            readOnly={save.isPending}
          />
        )}
      </fieldset>
      <SaveBar
        message={bar.message}
        invalid={bar.invalid}
        saved={bar.saved}
        dirty={bar.dirty}
        saving={save.isPending}
        onDiscard={discard}
        onSave={submit}
      />
    </div>
  )
}
