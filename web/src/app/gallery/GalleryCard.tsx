import { type MouseEvent, useId } from 'react'
import { Icon } from '../../ui/brand/Icon'
import { Badge } from '../../ui/display/Badge'
import { Skeleton } from '../../ui/feedback/Skeleton'
import styles from './GalleryCard.module.css'
import { GalleryMap } from './GalleryMap'
import type { GalleryCity } from './gallery-api'
import { cardLanguages, cardMeta, mapLabel } from './gallery-text'
import { leaveByCard } from './gallery-view'

const TEXT = {
  featured: 'Featured',
}

interface GalleryCardProps {
  city: GalleryCity
  now: Date
}

/** A city of the gallery: the whole card is one link to it. */
export function GalleryCard({ city, now }: GalleryCardProps) {
  const id = useId()
  const { repo, thumbnail } = city
  const slash = repo.indexOf('/')
  const leave = (event: MouseEvent) => {
    // A new tab leaves this page where it is.
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey) {
      leaveByCard(repo)
    }
  }
  return (
    <a
      href={`/${repo}`}
      data-city=""
      className={styles.card}
      onClick={leave}
      aria-labelledby={`${id}-name`}
      aria-describedby={city.featured ? `${id}-featured ${id}-meta` : `${id}-meta`}
    >
      <span className={styles.view}>
        <GalleryMap
          map={thumbnail?.map ?? null}
          label={thumbnail ? mapLabel(repo, thumbnail.islandCount) : undefined}
          className={styles.map}
        />
        {city.featured && (
          <span id={`${id}-featured`} className={styles.featured}>
            <Icon name="star" size={14} />
            {TEXT.featured}
          </span>
        )}
      </span>
      <span className={styles.body}>
        <span id={`${id}-name`} className={styles.name} title={repo}>
          <span className={styles.owner}>{repo.slice(0, slash + 1)}</span>
          <span className={styles.repo}>{repo.slice(slash + 1)}</span>
        </span>
        <span id={`${id}-meta`} className={styles.meta}>
          {cardMeta(city, now)}
        </span>
        <span className={styles.languages}>
          {cardLanguages(thumbnail?.languages ?? []).map((language) => (
            <Badge key={language} kind="language" language={language} />
          ))}
        </span>
      </span>
    </a>
  )
}

/** The place of a card still to come. */
export function GalleryCardSkeleton() {
  return (
    <div className={`${styles.card} ${styles.waiting}`}>
      <div className={styles.view} />
      <div className={styles.body}>
        <Skeleton width="70%" height="20px" />
        <Skeleton width="55%" height="16px" />
        <Skeleton width="45%" height="24px" />
      </div>
    </div>
  )
}
