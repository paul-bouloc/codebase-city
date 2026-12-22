import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PurgeCityDialog, type PurgePhase } from './PurgeCityDialog'

const MB = 1024 * 1024
const LATEST = '41ac90e'.padEnd(40, '0')
const OLDER = 'b'.repeat(40)
const CITY = {
  repo: 'kubernetes/kubernetes',
  commits: [
    { sha: LATEST, committedAt: new Date(), bytes: 3 * MB },
    { sha: OLDER, committedAt: new Date(), bytes: 1.6 * MB },
  ],
  bytes: 4.6 * MB,
}

function render(phase: PurgePhase, commit = LATEST, city = CITY) {
  return renderToStaticMarkup(
    <PurgeCityDialog
      city={city}
      commit={commit}
      phase={phase}
      onPurge={() => {}}
      onClose={() => {}}
    />,
  )
}

describe('PurgeCityDialog', () => {
  it('chooses the whole repository first, from the row', () => {
    const html = render('asking')
    expect(html).toContain('Purge kubernetes/kubernetes?')
    expect(html).toContain('<legend')
    expect(html).toContain('What to purge')
    expect(html).toContain('Only commit <code')
    expect(html).toContain('41ac90e</code>')
    expect(html).toMatch(
      /type="radio"[^>]*checked=""[^>]*\/><span>The whole repository \(2 commits\)/,
    )
    expect(html).toContain('This deletes the city and its stored commits (4.6 MB).')
    expect(html).toContain('Type <code>kubernetes/kubernetes</code> to confirm')
    expect(html).toContain('The purge button unlocks when the name matches.')
    // Blocked until the name matches, and says why.
    expect(html).toMatch(/aria-disabled="true"[^>]*>.*Purge the repository/s)
    expect(html).not.toContain('role="alert"')
  })

  it('chooses an older commit from its own button', () => {
    const html = render('asking', OLDER)
    expect(html).toContain('This deletes commit bbbbbbb (1.6 MB).')
    expect(html).toContain('Purge the commit')
  })

  it('has nothing to choose for a city of one commit', () => {
    const html = render('asking', LATEST, { ...CITY, commits: CITY.commits.slice(0, 1) })
    expect(html).not.toContain('What to purge')
    expect(html).toContain('Purge the repository')
  })

  it('waits for the answer, then says a failure deleted nothing', () => {
    expect(render('purging')).toContain('Purging…')
    const failed = render('failed')
    expect(failed).toContain('The city couldn’t be purged.')
    expect(failed).toContain('Nothing was deleted.')
    expect(failed).toContain('Try again')
  })
})
