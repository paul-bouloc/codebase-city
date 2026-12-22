import { useId, useRef, useState } from 'react'
import { Button } from '../../ui/actions/Button'
import { ConfirmField } from '../../ui/actions/ConfirmField'
import { confirmationMatches } from '../../ui/actions/confirmation'
import { Dialog } from '../../ui/feedback/Dialog'
import { InlineAlert } from '../../ui/feedback/InlineAlert'
import { LiveRegion } from '../../ui/feedback/LiveRegion'
import type { AdminCity } from './cities-api'
import { PURGE_HELP, purgeText, shortSha, wholeLabel } from './cities-text'
import styles from './PurgeCityDialog.module.css'

const TEXT = {
  title: (repo: string) => `Purge ${repo}?`,
  what: 'What to purge',
  only: 'Only commit',
  cancel: 'Cancel',
  purgeRepo: 'Purge the repository',
  purgeCommit: 'Purge the commit',
  purging: 'Purging…',
  tryAgain: 'Try again',
  failedTitle: 'The city couldn’t be purged.',
  failedBody: 'Nothing was deleted. Try again in a moment.',
}

/** Where the purge stands: `asking` until confirmed, then the server's answer. */
export type PurgePhase = 'asking' | 'purging' | 'failed'

interface PurgeCityDialogProps {
  city: Pick<AdminCity, 'repo' | 'commits' | 'bytes'>
  // The commit offered alone: the latest one from the row, an older one from its own button.
  commit: string
  phase: PurgePhase
  // Another choice made: what to purge changed.
  onChoose?: () => void
  // Null for the whole city.
  onPurge: (commit: string | null) => void
  // Ignored while the purge is under way.
  onClose: () => void
}

/**
 * Purging a city: one commit or the whole repository, then its name typed again. From the row, the
 * whole repository is chosen first, as the design draws it; a city of one commit has nothing to
 * choose.
 * The page mounts it anew at each opening, so the field always starts empty.
 */
export function PurgeCityDialog({
  city,
  commit,
  phase,
  onChoose,
  onPurge,
  onClose,
}: PurgeCityDialogProps) {
  const choice = city.commits.length > 1
  // From the row, the whole city first; from an older commit's button, that commit.
  const [whole, setWhole] = useState(commit === city.commits[0]?.sha)
  const [value, setValue] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const helpId = useId()
  const name = useId()
  const purging = phase === 'purging'
  const chosen = whole || !choice ? null : commit
  const choose = (wholeCity: boolean) => {
    setWhole(wholeCity)
    onChoose?.()
  }
  const matches = confirmationMatches(value, city.repo)
  const close = () => {
    if (!purging) {
      onClose()
    }
  }
  return (
    <Dialog
      open
      onClose={close}
      title={TEXT.title(city.repo)}
      initialFocus={field}
      actions={
        <>
          <Button onClick={close} disabled={purging}>
            {TEXT.cancel}
          </Button>
          <Button
            variant="danger"
            className={styles.purge}
            blocked={!matches}
            aria-describedby={matches ? undefined : helpId}
            loading={purging}
            loadingLabel={TEXT.purging}
            onClick={() => onPurge(chosen)}
          >
            {phase === 'failed'
              ? TEXT.tryAgain
              : chosen === null
                ? TEXT.purgeRepo
                : TEXT.purgeCommit}
          </Button>
        </>
      }
    >
      <p>{purgeText(city, chosen)}</p>
      {choice && (
        // The design's radiogroup: native radio buttons, grouped and named by the legend.
        <fieldset className={styles.choice} disabled={purging}>
          <legend className={styles.legend}>{TEXT.what}</legend>
          <label className={styles.option}>
            <input type="radio" name={name} checked={!whole} onChange={() => choose(false)} />
            <span>
              {TEXT.only} <code className={styles.code}>{shortSha(commit)}</code>
            </span>
          </label>
          <label className={styles.option}>
            <input type="radio" name={name} checked={whole} onChange={() => choose(true)} />
            <span>{wholeLabel(city)}</span>
          </label>
        </fieldset>
      )}
      <ConfirmField
        expected={city.repo}
        value={value}
        onChange={setValue}
        readOnly={purging}
        inputRef={field}
        helpId={helpId}
        help={PURGE_HELP}
      />
      <LiveRegion>
        {phase === 'failed' && (
          <InlineAlert tone="error" title={TEXT.failedTitle}>
            {TEXT.failedBody}
          </InlineAlert>
        )}
      </LiveRegion>
    </Dialog>
  )
}
