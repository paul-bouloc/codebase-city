import { LinkButton } from '../../ui/actions/LinkButton'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import { ChartSea } from '../site/ChartSea'
import { SiteLayout } from '../site/SiteLayout'
import { GALLERY_PATH } from '../site/site-links'
import styles from './NotFoundPage.module.css'

const TEXT = {
  tab: 'Page not found',
  eyebrow: 'Error 404',
  title: 'Nothing on this island.',
  body: 'This page doesn’t exist, or it drifted away. The lighthouse is off, the boat is waiting.',
  home: 'Back to the home page',
  gallery: 'Explore the gallery',
}

// Any address that is neither a page of the site nor `owner/repo`. The sea stays empty until the
// engine can draw an islet on it.
export function NotFoundPage() {
  usePageTitle(pageTitle(TEXT.tab))
  const heading = usePageFocus<HTMLHeadingElement>()
  return (
    <SiteLayout>
      <div className={styles.page}>
        <div className={styles.text}>
          <p className={styles.eyebrow}>{TEXT.eyebrow}</p>
          <h1 ref={heading} tabIndex={-1} className={styles.title}>
            {TEXT.title}
          </h1>
          <p className={styles.body}>{TEXT.body}</p>
          <div className={styles.actions}>
            <LinkButton variant="primary" icon="arrow-left" href="/">
              {TEXT.home}
            </LinkButton>
            <LinkButton href={GALLERY_PATH}>{TEXT.gallery}</LinkButton>
          </div>
        </div>
        <div aria-hidden="true">
          <ChartSea className={styles.sea} />
        </div>
      </div>
    </SiteLayout>
  )
}
