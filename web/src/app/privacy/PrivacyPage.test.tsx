import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PrivacyPoints } from './PrivacyPage'

// The promise, word for word: a change here is a change of what the site keeps.
const PROMISE = [
  'If you sign in, we keep your GitHub id, login and avatar URL, your sign-up and last visit dates, and the analyses you start (for the daily quota). Nothing else: no email, no GitHub token, no access to your repositories.',
  'About repositories, we keep the analysis results of public repositories: their structure (folder, file and function names, imports) and the comment at the top of each file, not the rest of their code. The code shown in file panels is fetched by your browser straight from GitHub. We count how many people open each city, once per day, without storing who they are.',
  'Cookies: one session cookie when you are signed in, and a short-lived one while you sign in. No tracking, no analytics.',
  'Delete everything with Delete my account in My account.',
  'Hosted on Railway. Questions: open an issue on the project’s GitHub.',
]

function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

describe('PrivacyPoints', () => {
  it('says the five points, word for word', () => {
    const html = renderToStaticMarkup(<PrivacyPoints accountHref="/account" />)
    const points = html.split('</li>').slice(0, -1).map(text)
    expect(points).toEqual(PROMISE)
  })

  it('signs in first when signed out', () => {
    const html = renderToStaticMarkup(
      <PrivacyPoints accountHref="/api/auth/github?return_to=%2Faccount" />,
    )
    expect(html.match(/href="\/api\/auth\/github\?return_to=%2Faccount"/g)).toHaveLength(2)
  })

  it('sends to the account page and to the issues', () => {
    const html = renderToStaticMarkup(<PrivacyPoints accountHref="/account" />)
    expect(html.match(/href="\/account"/g)).toHaveLength(2)
    expect(html).toContain('href="https://github.com/paul-bouloc/codebase-city/issues"')
  })
})
