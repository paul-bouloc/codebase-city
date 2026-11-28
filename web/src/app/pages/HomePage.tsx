import { HomeHero } from '../home/HomeHero'
import { HowItWorks } from '../home/HowItWorks'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import { SiteLayout } from '../site/SiteLayout'

// `/`: what the site does, the field to paste a repository, examples. No gallery yet.
export function HomePage() {
  usePageTitle(pageTitle())
  const heading = usePageFocus<HTMLHeadingElement>()
  return (
    <SiteLayout>
      <HomeHero headingRef={heading} />
      <HowItWorks />
    </SiteLayout>
  )
}
