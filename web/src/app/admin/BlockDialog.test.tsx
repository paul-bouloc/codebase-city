import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BlockDialog, type BlockPhase } from './BlockDialog'

function render(phase: BlockPhase) {
  return renderToStaticMarkup(
    <BlockDialog login="lena-okafor" phase={phase} onBlock={() => {}} onClose={() => {}} />,
  )
}

describe('BlockDialog', () => {
  it('asks for a reason, naming the user by login', () => {
    const html = render('asking')
    expect(html).toContain('Block lena-okafor?')
    expect(html).toContain(
      'lena-okafor won’t be able to build or rebuild cities. Their cities stay public and they can still sign in and view everything. Queued analyses are cancelled and refunded.',
    )
    expect(html).toContain('Reason')
    expect(html).toContain(' · required, only visible to admins')
    expect(html).toContain('aria-required="true"')
    expect(html).toContain('maxLength="500"')
    expect(html).toContain('0 / 500 characters')
    expect(html).toContain('Cancel')
    expect(html).toMatch(/>Block lena-okafor</)
    expect(html).not.toContain('role="alert"')
  })

  it('keeps the reason while blocking', () => {
    const html = render('blocking')
    expect(html).toContain('readOnly')
    expect(html).toContain('Blocking…')
  })

  it('says a failure changed nothing, and offers to try again', () => {
    const html = render('failed')
    expect(html).toContain('The block couldn’t be saved.')
    expect(html).toContain('Nothing was changed.')
    expect(html).toContain('Try again')
  })
})
