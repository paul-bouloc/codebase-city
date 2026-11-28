import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DeleteZone } from './AccountPage'
import type { DeletePhase } from './account-text'
import { DeleteDialog } from './DeleteDialog'

function render(phase: DeletePhase) {
  return renderToStaticMarkup(
    <DeleteDialog
      open={false}
      login="lena-okafor"
      phase={phase}
      onDelete={() => {}}
      onClose={() => {}}
    />,
  )
}

describe('DeleteDialog', () => {
  it('asks to type the login, the delete button blocked with its reason', () => {
    const html = render('asking')
    expect(html).toContain('Delete your account?')
    expect(html).toContain(
      'This removes your GitHub connection and your analysis history. Cities you built stay public in the gallery. This can’t be undone.',
    )
    expect(html).toContain('<code>lena-okafor</code>')
    expect(html).toContain('The delete button unlocks when the login matches.')
    expect(html).toMatch(/aria-disabled="true"[^>]*>.*Delete account/)
    expect(html).toContain('Cancel')
    expect(html).toContain('aria-label="Close"')
    // The blocked button points to its reason.
    const help = html.match(/<p id="([^"]+)"[^>]*aria-live/)?.[1]
    expect(help).toBeDefined()
    expect(html).toMatch(new RegExp(`aria-describedby="${help}"[^>]*>.*Delete account`))
  })

  it('while deleting, keeps the field and says so', () => {
    const html = render('deleting')
    expect(html).toContain('readOnly')
    expect(html).toContain('Deleting…')
    expect(html).toContain('aria-busy="true"')
  })

  it('after a failure, says nothing was removed and offers to try again', () => {
    const html = render('failed')
    expect(html).toContain('We couldn’t delete your account.')
    expect(html).toContain('Nothing was removed and you’re still signed in. Try again in a moment.')
    expect(html).toContain('Try again')
  })

  it('once done, only leads home', () => {
    const html = render('done')
    expect(html).toContain('Your account is deleted')
    expect(html).toContain(
      'You’re signed out. Your analysis history is gone; the cities you built stay in the gallery for everyone. Thanks for visiting.',
    )
    expect(html).toContain('href="/"')
    expect(html).toContain('Back to the home page')
    expect(html).not.toContain('aria-label="Close"')
    expect(html).not.toContain('Cancel')
    // The way home, which takes the focus, carries the message.
    const message = html.match(/<p id="([^"]+)">/)?.[1]
    expect(message).toBeDefined()
    expect(html).toContain(`aria-describedby="${message}"`)
  })
})

describe('DeleteZone', () => {
  it('says what deleting removes, last on the page', () => {
    const html = renderToStaticMarkup(<DeleteZone onOpen={() => {}} />)
    expect(html).toContain('Delete my account')
    expect(html).toContain(
      'Removes your GitHub connection and your history. Cities you built stay in the gallery.',
    )
    expect(html).toContain('Delete my account…')
  })
})
