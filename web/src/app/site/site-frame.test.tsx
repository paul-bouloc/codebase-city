import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BuildPanel } from '../build/BuildPanel'
import { SiteFooter } from './SiteFooter'

describe('the site frame', () => {
  it('links every public page to the privacy page', () => {
    const html = renderToStaticMarkup(<SiteFooter />)
    expect(html).toMatch(/href="\/privacy"[^>]*>Privacy</)
  })

  it('links the privacy page under the sign-in button of the Build panel', () => {
    const html = renderToStaticMarkup(
      <BuildPanel
        state={{ kind: 'signed-out' }}
        repo="excalidraw/excalidraw"
        cost={null}
        githubUrl="https://github.com/excalidraw/excalidraw"
        launching={false}
        refreshing={false}
        now={new Date('2026-11-28T12:00:00Z')}
        onBuild={() => {}}
        onSignIn={() => {}}
        onSignInAgain={() => {}}
        onRefresh={() => {}}
      />,
    )
    expect(html.indexOf('Sign in with GitHub to build it')).toBeLessThan(html.indexOf('/privacy'))
    expect(html).toMatch(/href="\/privacy"[^>]*>Privacy</)
  })
})
