import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { type ImageStatus, SharePanel } from './SharePanel'

const render = (props: { open?: boolean; latest?: boolean; imageStatus?: ImageStatus } = {}) =>
  renderToStaticMarkup(
    <SharePanel
      id="city-share"
      open={props.open ?? true}
      link="https://codebase.city/acme/harbor/at/abc#cam=1,2,3,4,5"
      help="Keeps the camera."
      latest={props.latest ?? false}
      onLatestChange={() => {}}
      latestHelp="Off: the link stays on commit abc, even after a rebuild."
      badge="[![View as a city](https://codebase.city/badge.svg)](https://codebase.city/acme/harbor)"
      badgeSrc="/badge.svg"
      onCopyLink={() => {}}
      onCopyBadge={() => {}}
      onDownloadImage={() => {}}
      imageStatus={props.imageStatus ?? 'idle'}
      onClose={() => {}}
    />,
  )

describe('SharePanel', () => {
  it('is a dialog named by its title, out of reach while closed', () => {
    const open = render()
    expect(open).toContain('role="dialog"')
    expect(open).toContain('id="city-share"')
    expect(open).toMatch(/aria-labelledby="([^"]+)"[\s\S]*<h2[^>]*id="\1"[^>]*>Share this view/)
    expect(open).not.toContain('inert')
    expect(render({ open: false })).toContain('inert')
  })

  it('shows the link read only, labelled and described, with one filled button', () => {
    const html = render()
    expect(html).toMatch(
      /<label for="([^"]+)"[^>]*>Link to this view<\/label>[\s\S]*<input id="\1"/,
    )
    expect(html).toContain('value="https://codebase.city/acme/harbor/at/abc#cam=1,2,3,4,5"')
    expect(html).toMatch(/aria-describedby="([^"]+)"[\s\S]*<p id="\1"[^>]*>Keeps the camera\.<\/p>/)
    expect(html.match(/readOnly|readonly/g)).toHaveLength(2)
    expect(html).toContain('Copy link')
    expect(html.match(/primary/g)).toHaveLength(1)
  })

  it('names its switch and tells what it does', () => {
    const html = render({ latest: true })
    expect(html).toContain('role="switch"')
    expect(html).toContain('aria-checked="true"')
    expect(html).toMatch(
      /aria-labelledby="([^"]+)"[\s\S]*id="\1"[^>]*>Always show the latest version/,
    )
    expect(html).toContain('Off: the link stays on commit abc, even after a rebuild.')
  })

  it('previews the badge and gives its Markdown', () => {
    const html = render()
    expect(html).toContain('src="/badge.svg"')
    expect(html).toContain('alt="View as a city"')
    expect(html).toContain('aria-label="Badge Markdown"')
    expect(html).toContain('>Copy<')
  })

  it('offers the picture of the view, its size told, and shows while it is being made', () => {
    const html = render()
    expect(html).toMatch(/aria-labelledby="([^"]+)"[\s\S]*id="\1"[^>]*>Image of this view</)
    expect(html).toMatch(
      /<p id="([^"]+)"[^>]*>PNG · 2400 × 1500, without the interface<\/p>[\s\S]*aria-describedby="\1"[^>]*>[\s\S]*Download image/,
    )
    // The button holds its busy label at all times, for a steady width: `aria-busy` tells.
    expect(html).toContain('Making the image…')
    expect(html).not.toContain('aria-busy="true"')
    expect(render({ imageStatus: 'busy' })).toContain('aria-busy="true"')
  })

  it('tells a screen reader the picture is being made, then saved', () => {
    const region = (html: string) => /<div aria-live="polite"[^>]*>(.*?)<\/div>/.exec(html)?.[1]
    expect(region(render())).toBe('')
    expect(region(render({ imageStatus: 'busy' }))).toBe('Making the image…')
    expect(region(render({ imageStatus: 'done' }))).toBe('Image downloaded')
    expect(render({ imageStatus: 'done' })).not.toContain('aria-busy="true"')
  })
})
