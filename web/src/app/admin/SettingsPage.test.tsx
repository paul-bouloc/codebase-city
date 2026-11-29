import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { ToastProvider } from '../../ui/feedback/ToastProvider'
import { type AdminSettings, settingsQuery } from './admin-api'
import { clockTime } from './return-time'
import { SettingsPage } from './SettingsPage'

const SETTINGS: AdminSettings = {
  values: {
    userQuota: 10,
    siteLimit: 200,
    workers: 2,
    archiveMb: 512,
    unpackedGb: 2.5,
    maxFiles: 50_000,
    keptMb: 400,
    downloadSeconds: 60,
    analysisSeconds: 180,
    commitsKept: 3,
  },
  maintenance: { on: false, until: null },
}

function render(settings: AdminSettings | 'failed' | null): string {
  const client = new QueryClient()
  const key = settingsQuery().queryKey
  if (settings === 'failed') {
    client
      .getQueryCache()
      .build(client, { queryKey: key })
      .setState({
        status: 'error',
        error: new Error('down'),
      })
  } else if (settings) {
    client.setQueryData(key, settings)
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter>
          <SettingsPage />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('SettingsPage', () => {
  it('shows the four groups with the values in force', () => {
    const html = render(SETTINGS)
    expect(html).toContain('>Settings</h1>')
    expect(html).toContain('Limits and guards apply to new analyses only')
    for (const group of ['Limits', 'Guards', 'Time and storage', 'Maintenance']) {
      expect(html).toContain(`>${group}</legend>`)
    }
    expect(html).toContain('id="setting-siteLimit"')
    expect(html).toContain('value="50000"')
    expect(html).toContain('value="2.5"')
    expect(html).toContain('Default 200 analyses · at least the per-user quota')
    expect(html).toContain('No unsaved changes')
  })

  it('shows maintenance off, without a return time', () => {
    const html = render(SETTINGS)
    expect(html).toContain('role="switch"')
    expect(html).toContain('aria-checked="false"')
    expect(html).toContain('>Off<')
    expect(html).not.toContain('Back around')
  })

  it('shows maintenance on, with its return time on this clock', () => {
    // An hour from now, on the minute: a passed time shows as none.
    const at = new Date(Date.now() + 60 * 60 * 1000)
    at.setSeconds(0, 0)
    const until = at.toISOString()
    const html = render({ ...SETTINGS, maintenance: { on: true, until } })
    expect(html).toContain('aria-checked="true"')
    expect(html).toContain('On · shown to everyone who tries to build')
    expect(html).toContain('Back around')
    expect(html).toContain('type="time"')
    expect(html).toContain(`value="${clockTime(until)}"`)
  })

  it('waits for the settings, without a form', () => {
    const html = render(null)
    expect(html).toContain('aria-busy="true"')
    expect(html).not.toContain('<fieldset')
  })

  it('says when the settings could not be read, with Try again', () => {
    const html = render('failed')
    expect(html).toContain('The settings couldn’t be loaded.')
    expect(html).toContain('Try again')
    expect(html).not.toContain('<fieldset')
  })
})
