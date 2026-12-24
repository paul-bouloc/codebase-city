import { useRef } from 'react'
import { useLocation } from 'react-router'
import { GallerySection } from '../gallery/GallerySection'
import { HomeHero } from '../home/HomeHero'
import { HowItWorks } from '../home/HowItWorks'
import { pageTitle, usePageFocus, usePageTitle } from '../routes/use-page'
import { SiteLayout } from '../site/SiteLayout'
import { GALLERY_HASH } from '../site/site-links'

// `/`: what the site does, the field to paste a repository, examples, and the cities already built.
export function HomePage() {
  usePageTitle(pageTitle())
  const heading = usePageFocus<HTMLHeadingElement>()
  const toGallery = useLocation().hash === GALLERY_HASH
  const field = useRef<HTMLDivElement>(null)
  return (
    <SiteLayout>
      <HomeHero headingRef={toGallery ? undefined : heading} fieldRef={field} />
      <HowItWorks />
      <GallerySection
        headingRef={toGallery ? heading : undefined}
        onBuild={() => field.current?.querySelector('input')?.focus()}
      />
    </SiteLayout>
  )
}
