import { Logo } from '../../ui/brand/Logo'
import styles from './SiteFooter.module.css'

const TEXT = {
  credit: 'Personal project, hosted by Railway',
  links: 'Project links',
  source: 'Source on GitHub',
  license: 'MIT License',
}

const SOURCE_URL = 'https://github.com/paul-bouloc/codebase-city'
const LICENSE_URL = `${SOURCE_URL}/blob/main/LICENSE`

// Common to every public page. No Privacy link until its page exists.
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
            <a className={styles.link} href={LICENSE_URL}>
              {TEXT.license}
            </a>
          </li>
        </ul>
      </nav>
    </footer>
  )
}
