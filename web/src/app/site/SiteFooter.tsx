import { Logo } from '../../ui/brand/Logo'
import { LICENSE_URL, SOURCE_URL } from './project-links'
import styles from './SiteFooter.module.css'
import { PRIVACY_PATH } from './site-links'

const TEXT = {
  credit: 'Personal project, hosted by Railway',
  links: 'Project links',
  source: 'Source on GitHub',
  privacy: 'Privacy',
  license: 'License',
}

// Common to every public page.
export function SiteFooter() {
  return (
    <footer className={styles.footer}>
      <p className={styles.credit}>
        <Logo variant="mark" size={24} />
        {TEXT.credit}
      </p>
      <nav aria-label={TEXT.links}>
        <ul className={styles.links}>
          <li>
            <a className={styles.link} href={SOURCE_URL}>
              {TEXT.source}
            </a>
          </li>
          <li>
            <a className={styles.link} href={PRIVACY_PATH}>
              {TEXT.privacy}
            </a>
          </li>
          <li>
            <a className={styles.link} href={LICENSE_URL}>
              {TEXT.license}
            </a>
          </li>
        </ul>
      </nav>
    </footer>
  )
}
