import { type ChangeEvent, useEffect, useMemo, useRef, useState } from 'react'
import type { CityEngine } from '../../src/city/engine/city-engine'
import type { CityItem } from '../../src/city/interaction/city-items'
import type { PortList } from '../../src/city/interaction/open-port'
import { cityFromResult } from '../../src/city/world/from-result'
import type { CityLayout } from '../../src/city/world/layout'
import { syntheticCity, withCrossingCycles } from '../../src/city/world/synthetic'
import { decodeResult } from '../../src/data/decode-result'
import type { AnalysisResult } from '../../src/data/generated/AnalysisResult'
import { CityScreen } from '../../src/screen/CityScreen'
import { CityView } from '../../src/screen/CityView'
import { FOLDED, type GuideState, nextGuide } from '../../src/screen/guide/guide-state'
import { useDriveKeys } from '../../src/screen/keys/use-drive-keys'
import { hashOf } from '../../src/screen/selection/selection-hash'
import { PortCard } from '../../src/screen/tooltips/PortCard'
import { Button } from '../../src/ui/actions/Button'
import { archetypeGallery } from './archetype-gallery'
import styles from './CityPage.module.css'
import { isStage, stagedLayout } from './staged-layout'
import { variantGallery } from './variant-gallery'

const TEXT = {
  remount: 'Remount × 10',
  remounting: 'Remounting…',
  load: 'Load a result…',
  tools: 'Development',
  step: 'Tour step',
  noStep: 'None',
}

const REMOUNTS = 10

/** Results dropped in `web/dev/results/`, by name, to their URL: fetched only when shown. */
const RESULTS = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>('../results/*.json', {
      query: '?url',
      import: 'default',
      eager: true,
    }),
  ).map(([path, url]) => [path.replace(/^.*\/(.*)\.json$/, '$1'), url]),
)

/** Reads a positive integer from the query string. */
function param(name: string, fallback: number): number {
  const value = Number(new URLSearchParams(window.location.search).get(name))
  return Number.isInteger(value) && value > 0 ? value : fallback
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))

/**
 * A result written by `just ingest owner/repo --out result.json`, on the city screen: dropped in
 * `web/dev/results/`, it gets a button, and `?result=name` opens it; the selection is in the
 * fragment (`#file=path`, `#dir=path`). Without one, a synthetic city, bare, full screen:
 * `?islands=12&files=2000&seed=synthetic`, or every archetype on one island: `?gallery`, or with
 * import cycles across islands: `?cycles`, or every combination of the low buildings' pieces:
 * `?variants`.
 * `?look=x,y,distance[,azimuth,polar]` points the camera at a board point, for close captures.
 * `?select=path` selects the file or folder of that path once the city loads; `?port=path` opens
 * the port of that island; `?step=kind` shows that step of the tour (`entryPoints`, `cycles`…),
 * on its n-th shot with `&shot=n` (from 1, until the guide changes);
 * `?impact=path` answers what depends on that file, selected, and `&list` lists its dependents,
 * `&pick=path` the active row, `&chain` with its way to the file; `?route=a,b` how file `a` reaches
 * file `b`; `?cycle=n` where the cycles are, the n-th biggest on show (from 1); `?start=n` where
 * to start, the n-th row active (from 1, entry points then conductors); `?isolated=path` which
 * files are isolated, that one active (none for an empty path); `?layers=n` what breaks the
 * layers, the n-th pair on show (from 1, the most imports first), and `&imports` its imports.
 * `?stage=islands|first|full` shows a result bare, as it rises beside a build's progress (the
 * captures of `public/progress/`).
 * `?stats` shows the frame stats, and with them the drawing of every frame (on by default for a
 * synthetic city, `?stats=off` hides them); without, the city draws only when something changes,
 * as in the product.
 */
export function CityPage() {
  const query = useMemo(() => new URLSearchParams(window.location.search), [])
  const synthetic = useMemo(() => {
    if (query.has('variants')) {
      return variantGallery()
    }
    if (query.has('gallery')) {
      return archetypeGallery()
    }
    const seed = query.get('seed') ?? undefined
    const city = syntheticCity({
      islands: param('islands', 12),
      files: param('files', 2_000),
      seed,
    })
    return query.has('cycles') ? withCrossingCycles(city) : city
  }, [query])
  const [result, setResult] = useState<AnalysisResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const layout = useMemo(() => (result ? cityFromResult(result) : synthetic), [result, synthetic])
  const staged = useMemo(() => {
    const stage = query.get('stage')
    return isStage(stage) ? stagedLayout(layout, stage) : null
  }, [layout, query])
  const showStats = result
    ? query.has('stats') && query.get('stats') !== 'off'
    : query.get('stats') !== 'off'
  const [mount, setMount] = useState(0)
  const [remounting, setRemounting] = useState(false)
  const [engine, setEngine] = useState<CityEngine | null>(null)
  const [guide, setGuide] = useState<GuideState>(FOLDED)
  // The shot `?shot` names, from 0, for the step `?step` opens.
  const tourShot = useMemo(() => {
    const shot = Number(query.get('shot')) - 1
    return query.has('step') && Number.isInteger(shot) && shot >= 0 ? shot : undefined
  }, [query])
  const stepKind = guide.mode === 'touring' ? (result?.tour.steps[guide.step]?.kind ?? '') : ''

  // The step on show goes in the address, for a reload to come back to it.
  function changeGuide(next: GuideState) {
    setGuide(next)
    const kind = next.mode === 'touring' ? result?.tour.steps[next.step]?.kind : undefined
    const params = new URLSearchParams(window.location.search)
    params.delete('shot')
    if (kind) {
      params.set('step', kind)
    } else {
      params.delete('step')
    }
    if (next.mode === 'impact' && next.file !== undefined) {
      params.set('impact', next.file)
    } else {
      params.delete('impact')
    }
    const listed = next.mode === 'impact' && next.list === true
    for (const [key, on, value] of [
      ['list', listed, ''],
      ['pick', listed && next.pick !== undefined, next.pick ?? ''],
      ['chain', listed && next.chain === true, ''],
    ] as const) {
      if (on) {
        params.set(key, value)
      } else {
        params.delete(key)
      }
    }
    if (next.mode === 'route') {
      params.set('route', `${next.from ?? ''},${next.to ?? ''}`)
    } else {
      params.delete('route')
    }
    if (next.mode === 'cycles') {
      params.set('cycle', String((next.cycle ?? -1) + 1))
    } else {
      params.delete('cycle')
    }
    if (next.mode === 'begin') {
      params.set('start', String((next.row ?? -1) + 1))
    } else {
      params.delete('start')
    }
    if (next.mode === 'isolated') {
      params.set('isolated', next.pick ?? '')
    } else {
      params.delete('isolated')
    }
    if (next.mode === 'layers') {
      params.set('layers', String((next.pair ?? -1) + 1))
    } else {
      params.delete('layers')
    }
    if (next.mode === 'layers' && next.imports) {
      params.set('imports', '')
    } else {
      params.delete('imports')
    }
    window.history.replaceState(null, '', `?${params}${window.location.hash}`)
  }

  function chooseStep(kind: string) {
    const step = result?.tour.steps.findIndex((each) => each.kind === kind) ?? -1
    changeGuide(step >= 0 ? { mode: 'touring', step, playing: false } : FOLDED)
  }

  // After the city loads (the view's effect runs first), the camera goes where `?look` says.
  // biome-ignore lint/correctness/useExhaustiveDependencies: again after each city loads
  useEffect(() => {
    const look = query.get('look')
    const [x, y, distance, azimuth, polar] = (look ?? '').split(',').map(Number)
    if (engine && x !== undefined && y !== undefined && distance) {
      engine.lookAt(x, y, distance, azimuth, polar)
    }
  }, [engine, layout])

  // Then the file or folder `?select` names is selected: the screen opens its sheet.
  // biome-ignore lint/correctness/useExhaustiveDependencies: again after each city loads
  useEffect(() => {
    const path = query.get('select')
    if (engine && path) {
      engine.selectPath(path)
    }
  }, [engine, layout])

  // And the port of the island `?port` names is opened.
  useEffect(() => {
    const path = query.get('port')
    const island = layout.islands.findIndex((each) => each.path === path)
    if (engine && island >= 0) {
      engine.openPortOf(island)
    }
  }, [engine, layout, query])

  // Engines leaking GPU memory warn in the console when they are disposed.
  async function remount() {
    setRemounting(true)
    for (let i = 0; i < REMOUNTS; i++) {
      setMount((value) => value + 1)
      await nextFrame()
      await nextFrame()
    }
    setRemounting(false)
  }

  // Two results opened in quick succession: only the last one shows.
  const latest = useRef(0)
  async function show(text: Promise<string>) {
    const request = ++latest.current
    try {
      const decoded = decodeResult(JSON.parse(await text))
      if (request !== latest.current) {
        return
      }
      // It opens on the step `?step` names, if its tour has it, or on the impact of the file
      // `?impact` names, which the fragment selects: in the same render as the city.
      const params = new URLSearchParams(window.location.search)
      const kind = params.get('step')
      const impact = params.get('impact')
      const [from = '', to = ''] = params.get('route')?.split(',') ?? []
      const route = params.has('route')
      // A place in the list, from 1; any other value opens on none.
      const cycle = Number(params.get('cycle') ?? 0) - 1
      const cycleAt =
        Number.isInteger(cycle) && cycle >= 0 && cycle < decoded.cycles.members.length
          ? cycle
          : null
      const { entries, conductors } = decoded.roles
      const startRows = entries.reasons.length + conductors.count.length
      const start = Number(params.get('start') ?? 0) - 1
      const startAt = Number.isInteger(start) && start >= 0 && start < startRows ? start : null
      const pairs = decoded.links.upward.filter((upward) => upward > 0).length
      const pair = Number(params.get('layers') ?? 0) - 1
      const pairAt = Number.isInteger(pair) && pair >= 0 && pair < pairs ? pair : null
      const step = decoded.tour.steps.findIndex((each) => each.kind === kind)
      if (impact && step < 0) {
        window.history.replaceState(null, '', `?${params}${hashOf({ kind: 'file', path: impact })}`)
      }
      setResult(decoded)
      setGuide(
        step >= 0
          ? { mode: 'touring', step, playing: false }
          : impact
            ? {
                mode: 'impact',
                step: 0,
                playing: false,
                file: impact,
                ...(params.has('list') ? { list: true } : {}),
                ...(params.has('list') && params.get('pick')
                  ? { pick: params.get('pick') ?? '' }
                  : {}),
                ...(params.has('list') && params.has('chain') ? { chain: true } : {}),
              }
            : route
              ? nextGuide(FOLDED, { kind: 'route', from: from || null, to: to || null }, 0)
              : params.has('cycle')
                ? nextGuide(FOLDED, { kind: 'cycles', cycle: cycleAt }, 0)
                : params.has('start')
                  ? nextGuide(FOLDED, { kind: 'begin', row: startAt }, 0)
                  : params.has('isolated')
                    ? nextGuide(
                        FOLDED,
                        { kind: 'isolated', file: params.get('isolated') || null },
                        0,
                      )
                    : params.has('layers')
                      ? nextGuide(
                          FOLDED,
                          { kind: 'layers', pair: pairAt, imports: params.has('imports') },
                          0,
                        )
                      : FOLDED,
      )
      setError(null)
    } catch (cause) {
      if (request === latest.current) {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    }
  }

  function open(name: string) {
    const url = RESULTS[name]
    if (url) {
      const next = new URLSearchParams(window.location.search)
      next.set('result', name)
      // The fragment, the selection, stays: the screen reads it once the city is there.
      window.history.replaceState(null, '', `?${next}${window.location.hash}`)
      void show(fetch(url).then((response) => response.text()))
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: opens the result of the URL once
  useEffect(() => {
    const name = query.get('result')
    if (name) {
      open(name)
    }
  }, [])

  async function load(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (file) {
      await show(file.text())
    }
    // The same file chosen again is a change too: to load it once more after an edit.
    event.target.value = ''
  }

  const tools = (
    <>
      {Object.keys(RESULTS)
        .sort()
        .map((name) => (
          <Button key={name} variant="secondary" onClick={() => open(name)}>
            {name}
          </Button>
        ))}
      <Button variant="secondary" onClick={() => input.current?.click()}>
        {TEXT.load}
      </Button>
      {result && (
        <label className={styles.step}>
          {TEXT.step}
          <select value={stepKind} onChange={(event) => chooseStep(event.target.value)}>
            <option value="">{TEXT.noStep}</option>
            {result.tour.steps.map((step) => (
              <option key={step.kind} value={step.kind}>
                {step.kind}
              </option>
            ))}
          </select>
        </label>
      )}
      <Button variant="secondary" onClick={remount} disabled={remounting}>
        {remounting ? TEXT.remounting : TEXT.remount}
      </Button>
      <input
        ref={input}
        className={styles.file}
        type="file"
        accept=".json,application/json"
        onChange={load}
      />
      {error && <p className={styles.error}>{error}</p>}
    </>
  )

  if (result && staged) {
    return (
      <main className={styles.page}>
        <BareCity key={mount} layout={staged} showStats={showStats} onEngine={setEngine} />
      </main>
    )
  }

  if (result) {
    return (
      <>
        <CityScreen
          key={mount}
          result={result}
          guide={guide}
          onGuideChange={changeGuide}
          tourShot={tourShot}
          // The tour that starts on its own would cover every capture: only with `?first`, and
          // never over the step `?step` opens.
          firstTour={query.has('first') && !query.has('step')}
          showStats={showStats}
          onEngine={setEngine}
        />
        <details className={styles.screenTools}>
          <summary>{TEXT.tools}</summary>
          <div className={styles.screenToolsBody}>{tools}</div>
        </details>
      </>
    )
  }

  return (
    <main className={styles.page}>
      <BareCity key={mount} layout={layout} showStats={showStats} onEngine={setEngine} />
      <div className={styles.tools}>{tools}</div>
    </main>
  )
}

/** A city without its interface: hover and click show what they select, Esc clears it. */
function BareCity({
  layout,
  showStats,
  onEngine,
}: {
  layout: CityLayout
  showStats: boolean
  onEngine: (engine: CityEngine | null) => void
}) {
  const [engine, setEngine] = useState<CityEngine | null>(null)
  const [selection, setSelection] = useState<CityItem | null>(null)
  const [port, setPort] = useState<PortList | null>(null)

  useEffect(() => {
    onEngine(engine)
    engine?.setListeners({ select: setSelection, port: setPort })
    // Gone, the page must not drive its disposed engine.
    return () => onEngine(null)
  }, [engine, onEngine])

  // Esc closes the port open, if any, or clears the selection.
  const portOpen = port !== null
  useEffect(() => {
    const clear = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return
      }
      if (portOpen) {
        engine?.closePort()
      } else {
        engine?.clearSelection()
      }
    }
    window.addEventListener('keydown', clear)
    return () => window.removeEventListener('keydown', clear)
  }, [engine, portOpen])

  useDriveKeys(engine)

  return (
    <>
      <CityView layout={layout} showStats={showStats} onEngine={setEngine} />
      {selection && <p className={styles.selection}>{selection.path}</p>}
      {port?.pointer && (
        <PortCard
          {...port}
          pointer={port.pointer}
          onFocusLink={(index) => engine?.focusPortLink(index)}
        />
      )}
    </>
  )
}
