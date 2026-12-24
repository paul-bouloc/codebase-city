import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigationType } from 'react-router'
import { GallerySection } from '../gallery/GallerySection'
import { returnToCard } from '../gallery/gallery-view'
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
  const type = useNavigationType()
  // Back or Forward, or the first page of the tab.
  const [returning] = useState(type === 'POP')
  const [direct] = useState(toGallery && returning)
  // After the heading took the focus: on Back, it goes to the card that led away.
  useEffect(() => {
    if (direct) {
      heading.current?.focus({ preventScroll: true })
    }
    if (returning) {
      returnToCard()
    }
  }, [direct, returning, heading])
  const field = useRef<HTMLDivElement>(null)
  return (
    <SiteLayout>
      <HomeHero headingRef={toGallery ? undefined : heading} fieldRef={field} />
      <HowItWorks />
      <GallerySection
        headingRef={toGallery ? heading : undefined}
        returning={returning}
        onBuild={() => field.current?.querySelector('input')?.focus()}
      />
    </SiteLayout>
  )
}
