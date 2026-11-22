import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LayersPanel, SHOWN_IMPORTS } from './LayersPanel'
import type { LayerImport, LayerPair, LayerPairs } from './layers'

const noop = () => {}

const FILES = ['src/vs/base/a.ts', 'src/vs/base/b.test.ts', 'src/vs/editor/editor.ts']
const FOLDERS = ['/', 'src/vs/base', 'src/vs/editor', 'pkg/util']

const pairOf = (imports: LayerImport[], more: Partial<LayerPair> = {}): LayerPair => ({
  link: 0,
  from: 0,
  to: 1,
  fromName: 'base',
  toName: 'editor',
  fromLayer: 1,
  toLayer: 3,
  upward: imports.length,
  production: imports.filter((each) => each.production).length,
  imports,
  files: new Set(imports.map((each) => each.from)).size,
  tests: imports.filter((each) => each.test).length,
  ...more,
})

const IMPORTS: LayerImport[] = [
  { from: 0, to: { file: 2 }, production: true, test: false },
  { from: 0, to: { dir: 3 }, production: true, test: false },
  { from: 1, to: { file: 2 }, production: false, test: true },
]

const layersOf = (pairs: LayerPair[], imports = 100): LayerPairs => ({
  layered: true,
  pairs,
  upward: pairs.reduce((sum, pair) => sum + pair.upward, 0),
  imports,
})

const panel = (layers: LayerPairs, chosen: number | null, listed = false) =>
  renderToStaticMarkup(
    <LayersPanel
      layers={layers}
      chosen={chosen}
      listed={listed}
      filePaths={FILES}
      folderPaths={FOLDERS}
      listRef={{ current: null }}
      onChoose={noop}
      onList={noop}
      onOpen={noop}
      onBack={noop}
      onCollapse={noop}
    />,
  )

describe('LayersPanel', () => {
  it('lists the pairs, the chosen one selected, and offers to list its imports', () => {
    const other = pairOf(IMPORTS.slice(0, 1), { link: 1, fromName: 'pkg', fromLayer: 2 })
    const html = panel(layersOf([pairOf(IMPORTS), other]), 0)
    expect(html).toContain('What breaks the layers?')
    expect(html).toContain('<b>4 imports go up a layer</b>')
    expect(html).toContain(' · 2 pairs of islands, most first')
    expect(html).toContain('>base<')
    expect(html).toContain('>L1<')
    expect(html).toContain('>L3<')
    expect(html).toContain('2 in production code · from 2 files')
    expect(html.match(/role="option"/g)).toHaveLength(2)
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(html).toContain('Show the 3 imports')
    expect(html).toContain('Enter lists its imports')
  })

  it('says no import goes up, and how many go between islands', () => {
    const html = panel(layersOf([], 21418), null)
    expect(html).toContain('role="status"')
    expect(html).toContain('No import goes up a layer.')
    expect(html).toContain('All 21,418 imports between islands go down a layer or stay on it.')
    expect(html).toContain('Back to questions')
    expect(html).not.toContain('role="listbox"')
  })

  it("lists a pair's imports, each from its file to what it imports", () => {
    const html = panel(layersOf([pairOf(IMPORTS)]), 0, true)
    expect(html).toContain('Back to the pairs')
    expect(html).toContain('3 imports going up · layer 1 to layer 3')
    expect(html).toContain('<b>3 imports from 2 files</b>')
    expect(html).toContain(' · 2 in production code, 1 in tests')
    // A Go package imported is named by its folder
    expect(html).toContain('>pkg/util/<')
    expect(html).toContain('>src/vs/editor/editor.ts<')
    expect(html.match(/>test</g)).toHaveLength(1)
    expect(html.match(/role="option"/g)).toHaveLength(3)
    expect(html).toContain('Enter selects the importing file · Esc back to the pairs')
    expect(html).not.toContain('shown in the city')
  })

  it('shows the first imports, then a link to the rest, and says how many the city draws', () => {
    const many = Array.from(
      { length: 70 },
      (_, file): LayerImport => ({ from: 0, to: { file }, production: true, test: false }),
    )
    const html = panel(layersOf([pairOf(many)]), 0, true)
    // The imports shown, and the link to the rest
    expect(html.match(/role="option"/g)).toHaveLength(SHOWN_IMPORTS + 1)
    expect(html).toContain('Show all 70')
    expect(html).toContain('60 of 70 shown in the city')
  })
})
