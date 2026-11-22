import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { StartPanel } from './StartPanel'
import type { ConductorRow, EntryRow, StartList } from './start'

const noop = () => {}

const entry: EntryRow = {
  kind: 'entry',
  path: 'src/server-main.ts',
  folder: false,
  target: [0, null],
  reason: 'packageScript',
  command: 'server',
  manager: 'npm',
}
const goPackage: EntryRow = {
  ...entry,
  path: 'cmd/tool',
  folder: true,
  target: [null, 3],
  reason: 'noImporter',
  command: null,
}
const conductor: ConductorRow = {
  kind: 'conductor',
  path: 'src/vs/workbench/workbench.ts',
  folder: false,
  target: [1, null],
  dependencies: 4812,
}

const panel = (list: StartList, active: number | null = 0) =>
  renderToStaticMarkup(
    <StartPanel
      list={list}
      active={active}
      listRef={{ current: null }}
      onActive={noop}
      onOpen={noop}
      onBack={noop}
      onCollapse={noop}
    />,
  )

describe('StartPanel', () => {
  it('lists the entry points, then the conductors, the active row selected', () => {
    const html = panel({ entries: [entry, goPackage], conductors: [conductor] })
    expect(html).toContain('ENTRY POINTS · 2')
    expect(html).toContain('CONDUCTORS · 1')
    expect(html).toContain('script “server” · <code')
    expect(html).toContain('npm run server</code>')
    expect(html).toContain('depends on 4,812 files')
    expect(html).toContain('· all shown in the city')
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(html).toContain('↑ ↓ to move · Enter flies to the file and selects it')
  })

  it('names a Go package by its folder', () => {
    const html = panel({ entries: [goPackage], conductors: [] })
    expect(html).toContain('>tool/<')
    expect(html).toContain('>cmd/<')
    const root = panel({ entries: [{ ...goPackage, path: '/' }], conductors: [] })
    expect(root).toContain('>/<')
    expect(root).not.toContain('>//<')
  })

  it('says a group is empty, and keeps the other', () => {
    const html = panel({ entries: [], conductors: [conductor] })
    expect(html).toContain('ENTRY POINTS · 0')
    expect(html).toContain('No entry point found.')
    expect(html).toContain('<b>No entry point</b> and <b>1 conductor</b>')
    expect(html.match(/role="option"/g)).toHaveLength(1)
  })

  it('shows two empty groups and no list when nothing was measured', () => {
    const html = panel({ entries: [], conductors: [] }, null)
    expect(html).toContain('No entry point found.')
    expect(html).toContain('No conductor found.')
    expect(html).not.toContain('role="listbox"')
    expect(html).not.toContain('to move')
  })
})
