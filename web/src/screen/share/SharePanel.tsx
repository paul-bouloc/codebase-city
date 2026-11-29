import { type KeyboardEvent, useEffect, useId } from 'react'
import { Button } from '../../ui/actions/Button'
import { Switch } from '../../ui/actions/Switch'
import { ScrollArea } from '../../ui/display/ScrollArea'
import { LiveRegion } from '../../ui/feedback/LiveRegion'
import { ControlHint } from '../parts/ControlHint'
import { Glass } from '../parts/Glass'
import { usePanelFocus } from '../sheets/use-panel-focus'
import styles from './SharePanel.module.css'

const TEXT = {
  title: 'Share this view',
  close: 'Close',
  closeKey: 'Esc',
  link: 'Link to this view',
  copyLink: 'Copy link',
  latest: 'Always show the latest version',
  badge: 'Badge for a README',
  badgeAlt: 'View as a city',
  badgeField: 'Badge Markdown',
  preview: 'preview',
  copy: 'Copy',
  image: 'Image of this view',
  imageHelp: 'PNG · 2400 × 1500, without the interface',
  downloadImage: 'Download image',
  makingImage: 'Making the image…',
  imageDone: 'Image downloaded',
}

export type ImageStatus = 'idle' | 'busy' | 'done'

interface SharePanelProps {
  // Given to the Share button's `aria-controls`.
  id: string
  open: boolean
  /** The link to this view, as the switch has it. */
  link: string
  /** What the link keeps. */
  help: string
  latest: boolean
  onLatestChange: (latest: boolean) => void
  /** What the switch does now. */
  latestHelp: string
  /** The badge's Markdown, and the address of its image. */
  badge: string
  badgeSrc: string
  /** The link's field takes the focus: it reads the camera again. */
  onLinkFocus?: () => void
  onCopyLink: () => void
  onCopyBadge: () => void
  onDownloadImage: () => void
  /**
   * Where the picture stands: being made (its button shows it), or saved. A screen reader hears of
   * both, the screen shows no toast for a saved one.
   */
  imageStatus?: ImageStatus
  // Esc, the close button or a click outside: as the About panel.
  onClose: () => void
}

// A popover under Share: the city stays visible and interactive behind it.
export function SharePanel({
  id,
  open,
  link,
  help,
  latest,
  onLatestChange,
  latestHelp,
  badge,
  badgeSrc,
  onLinkFocus,
  onCopyLink,
  onCopyBadge,
  onDownloadImage,
  imageStatus = 'idle',
  onClose,
}: SharePanelProps) {
  const titleId = useId()
  const linkId = useId()
  const helpId = useId()
  const latestId = useId()
  const latestHelpId = useId()
  const badgeId = useId()
  const imageId = useId()
  const imageHelpId = useId()
  const { panelRef, titleRef } = usePanelFocus<HTMLDivElement, HTMLHeadingElement>(open)

  // A click outside closes it, except on the button that toggles it.
  useEffect(() => {
    if (!open) {
      return
    }
    const handlePointer = (event: PointerEvent) => {
      const target = event.target as Element | null
      if (panelRef.current?.contains(target) || target?.closest(`[aria-controls="${id}"]`)) {
        return
      }
      onClose()
    }
    document.addEventListener('pointerdown', handlePointer)
    return () => document.removeEventListener('pointerdown', handlePointer)
  }, [open, id, onClose, panelRef])

  const handleEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
  }

  return (
    <Glass
      ref={panelRef}
      id={id}
      role="dialog"
      aria-labelledby={titleId}
      className={open ? `${styles.panel} ${styles.open}` : styles.panel}
      inert={!open}
      onKeyDown={handleEscape}
    >
      <div className={styles.header}>
        <h2 ref={titleRef} id={titleId} className={styles.title} tabIndex={-1}>
          {TEXT.title}
        </h2>
        <ControlHint text={TEXT.close} shortcut={TEXT.closeKey} side="bottom-end" describes={false}>
          {() => (
            <Button
              variant="ghost"
              iconOnly
              icon="close"
              label={TEXT.close}
              aria-keyshortcuts="Escape"
              onClick={onClose}
            />
          )}
        </ControlHint>
      </div>

      <ScrollArea className={styles.scroll} viewportClassName={styles.content}>
        <section className={styles.section}>
          <label htmlFor={linkId} className={styles.label}>
            {TEXT.link}
          </label>
          <div className={styles.copyRow}>
            <input
              id={linkId}
              className={styles.field}
              value={link}
              readOnly
              spellCheck={false}
              aria-describedby={helpId}
              onFocus={(event) => {
                const field = event.currentTarget
                onLinkFocus?.()
                // Once the fresh link is in: a new value would drop the selection.
                requestAnimationFrame(() => field.select())
              }}
            />
            <Button variant="primary" icon="copy" onClick={onCopyLink}>
              {TEXT.copyLink}
            </Button>
          </div>
          <p id={helpId} className={styles.help}>
            {help}
          </p>
        </section>

        <div className={styles.switchRow}>
          <Switch
            checked={latest}
            onChange={onLatestChange}
            labelledBy={latestId}
            describedBy={latestHelpId}
          />
          <div className={styles.switchText}>
            <span id={latestId} className={styles.switchLabel}>
              {TEXT.latest}
            </span>
            <span id={latestHelpId} className={styles.help}>
              {latestHelp}
            </span>
          </div>
        </div>

        <section className={`${styles.section} ${styles.ruled}`}>
          <span className={styles.label}>{TEXT.badge}</span>
          <div className={styles.preview}>
            <img src={badgeSrc} alt={TEXT.badgeAlt} width={206} height={20} />
            <span className={styles.previewCaption}>{TEXT.preview}</span>
          </div>
          <div className={styles.copyRow}>
            <input
              id={badgeId}
              className={styles.field}
              value={badge}
              readOnly
              spellCheck={false}
              aria-label={TEXT.badgeField}
              onFocus={(event) => event.currentTarget.select()}
            />
            <Button variant="secondary" icon="copy" onClick={onCopyBadge}>
              {TEXT.copy}
            </Button>
          </div>
        </section>

        <section className={`${styles.section} ${styles.ruled}`} aria-labelledby={imageId}>
          <span id={imageId} className={styles.label}>
            {TEXT.image}
          </span>
          <div className={styles.imageRow}>
            <p id={imageHelpId} className={styles.help}>
              {TEXT.imageHelp}
            </p>
            <Button
              variant="secondary"
              loading={imageStatus === 'busy'}
              loadingLabel={TEXT.makingImage}
              aria-describedby={imageHelpId}
              onClick={onDownloadImage}
            >
              {TEXT.downloadImage}
            </Button>
          </div>
          <LiveRegion className="visually-hidden">
            {imageStatus === 'busy' && TEXT.makingImage}
            {imageStatus === 'done' && TEXT.imageDone}
          </LiveRegion>
        </section>
      </ScrollArea>
    </Glass>
  )
}
