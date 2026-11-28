import { CityLoadCard } from '../city/CityLoadCard'
import { pageTitle, usePageTitle } from './use-page'

const TEXT = {
  site: 'Codebase City',
  tab: 'Something went wrong',
  failed: 'This page didn’t load.',
}

// Whatever breaks a page (a part of the site gone after an update, a browser without WebGL):
// the same card as a city that didn't load, and Try again loads the site afresh.
export function RouteError() {
  usePageTitle(pageTitle(TEXT.tab))
  return (
    <CityLoadCard
      repo={TEXT.site}
      failed
      failedTitle={TEXT.failed}
      onRetry={() => window.location.reload()}
    />
  )
}
