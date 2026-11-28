import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import { SiteLayout } from '../site/SiteLayout'
import styles from './HomePage.module.css'

const TEXT = {
  title: 'Codebase City',
}

// Placeholder until the home page is built: the site's frame and its name.
export function HomePage() {
  usePageTitle(pageTitle())
  const heading = usePageFocus<HTMLHeadingElement>()
  return (
    <SiteLayout>
      <h1 ref={heading} tabIndex={-1} className={styles.title}>
        {TEXT.title}
      </h1>
    </SiteLayout>
  )
}
