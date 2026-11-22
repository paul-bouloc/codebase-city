import { useEffect, useRef, useState } from 'react'
import type { SearchIndex } from '../search/search-index'
import { GuideCard, GuidePill, type GuideQuestion } from './GuideCard'
import type { GuideAction, GuideMode, GuideState } from './guide-state'
import { CyclesPanel, cyclesQuestion } from './questions/CyclesPanel'
import type { CycleList } from './questions/cycles'
import { DependentsPanel } from './questions/DependentsPanel'
import type { Dependents } from './questions/dependents'
import { IMPACT_QUESTION, ImpactPanel } from './questions/ImpactPanel'
import { IsolatedPanel } from './questions/IsolatedPanel'
import type { Impact } from './questions/impact'
import type { IsolatedList } from './questions/isolated'
import { ISOLATED_QUESTION, isolatedSubtitle } from './questions/isolated-text'
import { LayersPanel } from './questions/LayersPanel'
import type { LayerPairs } from './questions/layers'
import { LAYERS_QUESTION, layersSubtitle } from './questions/layers-text'
import { ROUTE_QUESTION, RoutePanel } from './questions/RoutePanel'
import type { Route } from './questions/route'
import { StartPanel } from './questions/StartPanel'
import type { StartList, StartRow } from './questions/start'
import { START_QUESTION, startSubtitle } from './questions/start-text'
import { TourPanel } from './TourPanel'
import type { TourTarget, TourText } from './tour/tour-spans'

interface GuideDockProps {
  state: GuideState
  dispatch: (action: GuideAction) => void
  length: string | null
  text: TourText | null
  steps: number
  repoName: string
  onChip: (target: TourTarget) => void
  /** What depends on the file asked about, while that answer is on show. */
  impact: Impact | null
  searchIndex: SearchIndex
  /** "What depends on this file?" asked from the questions. */
  onAskImpact: () => void
  /** A file chosen, or the field emptied, in the impact answer. */
  onImpactFile: (path: string | null) => void
  /** Its dependents, while they are listed. */
  dependents: Dependents | null
  /** Shift+Enter on a dependent: its sheet, which ends the impact. */
  onOpenDependent: (path: string) => void
  /** How a file reaches another, once both are chosen. */
  route: Route | null
  /** Every file's path, by file. */
  filePaths: readonly string[]
  /** "How does A reach B?" asked from the questions. */
  onAskRoute: () => void
  /** A file of a route chosen, or its field emptied. */
  onRouteFiles: (from: string | null, to: string | null) => void
  /** A stop of the route chosen. */
  onRouteStop: (path: string) => void
  /** Grows each time the route is asked from a file: the focus goes to the field it goes to. */
  routeAsked: number
  /** The city's cycles, the biggest first. */
  cycles: CycleList
  /** "Where are the cycles?" asked from the questions. */
  onAskCycles: () => void
  /** A file of the cycle on show chosen. */
  onCycleFile: (path: string) => void
  /** Where to start: the city's entry points, then its conductors. */
  start: StartList
  /** A place to start chosen: the camera flies to it, and it is selected. */
  onStartOpen: (row: StartRow) => void
  /** The files nothing imports and that import nothing, by island. */
  isolated: IsolatedList
  /** Every file's lines, by file. */
  fileLengths: readonly number[]
  /** An isolated file chosen: the camera flies to it, and it is selected. */
  onIsolatedOpen: (path: string) => void
  /** The pairs of islands whose imports go up the layers, the most first. */
  layers: LayerPairs
  /** Every folder's path, by folder. */
  folderPaths: readonly string[]
  /** An import up the layers chosen: the camera flies to its file, and it is selected. */
  onLayersOpen: (path: string) => void
}

/**
 * The guide at the bottom left: its pill, its card, or the tour. Opening moves the focus to the
 * title; folding gives it back to the pill, if it was in the guide.
 */
export function GuideDock({
  state,
  dispatch,
  length,
  text,
  steps,
  repoName,
  onChip,
  impact,
  searchIndex,
  onAskImpact,
  onImpactFile,
  dependents,
  onOpenDependent,
  route,
  filePaths,
  onAskRoute,
  onRouteFiles,
  onRouteStop,
  routeAsked,
  cycles,
  onAskCycles,
  onCycleFile,
  start,
  onStartOpen,
  isolated,
  fileLengths,
  onIsolatedOpen,
  layers,
  folderPaths,
  onLayersOpen,
}: GuideDockProps) {
  const dock = useRef<HTMLDivElement>(null)
  const pill = useRef<HTMLButtonElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const routeTo = useRef<HTMLInputElement>(null)
  const listButton = useRef<HTMLButtonElement>(null)
  // The rows of where to start, of the isolated files, or of the layers: one at a time.
  const answerRows = useRef<HTMLDivElement | null>(null)
  const shownMode = useRef<GuideMode>(state.mode)

  // Only a change of mode moves the focus: a guide mounted touring (development) leaves it alone.
  useEffect(() => {
    if (state.mode === shownMode.current) {
      return
    }
    shownMode.current = state.mode
    if (state.mode === 'folded') {
      const active = document.activeElement
      if (active === null || active === document.body || dock.current?.contains(active)) {
        pill.current?.focus()
      }
    } else if (
      (state.mode === 'begin' || state.mode === 'isolated' || state.mode === 'layers') &&
      answerRows.current
    ) {
      // A list opens on its first row, for the keys to go through it.
      answerRows.current.focus({ preventScroll: true })
    } else {
      title.current?.focus({ preventScroll: true })
    }
  }, [state.mode])

  // Back from the list of dependents, the answer shows as it was left, without coming in again.
  // The state is worked out while rendering, so that the first frame already has it; another
  // file, or another answer, comes in as usual.
  const listed = state.mode === 'impact' && state.list === true
  const shownFile = state.mode === 'impact' ? state.file : undefined
  const [shown, setShown] = useState({ listed, file: shownFile, back: false })
  if (shown.listed !== listed || shown.file !== shownFile) {
    setShown({
      listed,
      file: shownFile,
      back: shown.listed && !listed && shown.file === shownFile,
    })
  }
  // Where the user last was, the guide or elsewhere: the list leaving takes the focus with it,
  // so the focus alone cannot tell.
  const usedGuide = useRef(false)
  useEffect(() => {
    const heard = (event: Event) => {
      usedGuide.current =
        event.target instanceof Node && dock.current?.contains(event.target) === true
    }
    document.addEventListener('focusin', heard)
    document.addEventListener('pointerdown', heard)
    return () => {
      document.removeEventListener('focusin', heard)
      document.removeEventListener('pointerdown', heard)
    }
  }, [])
  // Back in the answer, the focus goes to the button that opened the list, if the user was in
  // the guide: Esc pressed in the city leaves it where it was.
  const wasListed = useRef(listed)
  useEffect(() => {
    if (wasListed.current && !listed && usedGuide.current) {
      listButton.current?.focus({ preventScroll: true })
    }
    wasListed.current = listed
  }, [listed])

  // A route asked from a file asks where to: its other field takes the focus, the answer open
  // already or not. After the effect above, which gives it to the title first.
  const askedRoute = useRef(routeAsked)
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new request is heard
  useEffect(() => {
    if (askedRoute.current === routeAsked) {
      return
    }
    askedRoute.current = routeAsked
    if (state.mode === 'route' && state.from !== undefined && state.to === undefined) {
      routeTo.current?.focus({ preventScroll: true })
    }
  }, [routeAsked])

  const startCount = start.entries.length + start.conductors.length
  const questions: GuideQuestion[] = [
    {
      title: START_QUESTION.title,
      subtitle: startSubtitle(start),
      icon: 'entry-point',
      onAsk: () => dispatch({ kind: 'begin', row: startCount > 0 ? 0 : null }),
    },
    { ...IMPACT_QUESTION, icon: 'foundation', onAsk: onAskImpact },
    { ...ROUTE_QUESTION, icon: 'route', onAsk: onAskRoute },
    { ...cyclesQuestion(cycles.cycles.length), icon: 'cycle', onAsk: onAskCycles },
    {
      title: ISOLATED_QUESTION.title,
      subtitle: isolatedSubtitle(isolated.files),
      icon: 'isolated',
      onAsk: () => {
        const first = isolated.islands[0]?.files[0]
        dispatch({
          kind: 'isolated',
          file: first === undefined ? null : (filePaths[first] ?? null),
        })
      },
    },
    // A city without layers has no imports going up them to ask about.
    ...(layers.layered
      ? [
          {
            title: LAYERS_QUESTION.title,
            subtitle: layersSubtitle(layers.upward),
            icon: 'layers' as const,
            onAsk: () => dispatch({ kind: 'layers', pair: layers.pairs.length > 0 ? 0 : null }),
          },
        ]
      : []),
  ]

  return (
    <div ref={dock} data-guide>
      {state.mode === 'folded' && (
        <GuidePill ref={pill} tour={length !== null} onOpen={() => dispatch({ kind: 'open' })} />
      )}
      {state.mode === 'open' && (
        <GuideCard
          ref={title}
          length={length}
          questions={questions}
          onStart={() => dispatch({ kind: 'start' })}
          onCollapse={() => dispatch({ kind: 'fold' })}
        />
      )}
      {listed && dependents && (
        <DependentsPanel
          ref={title}
          name={(state.file ?? '').slice((state.file ?? '').lastIndexOf('/') + 1)}
          dependents={dependents}
          pick={state.pick ?? null}
          onPick={(file, chain) => dispatch({ kind: 'pick', file, chain })}
          onOpen={onOpenDependent}
          onBack={() => dispatch({ kind: 'answer' })}
        />
      )}
      {/* A list of a file the city does not have (an address) shows the answer instead. */}
      {state.mode === 'impact' && !(listed && dependents) && (
        <ImpactPanel
          ref={title}
          file={state.file ?? null}
          impact={impact}
          searchIndex={searchIndex}
          onChoose={onImpactFile}
          onList={() => dispatch({ kind: 'list' })}
          listRef={listButton}
          still={shown.back && !listed}
          onBack={() => dispatch({ kind: 'questions' })}
          onClear={() => dispatch({ kind: 'questions' })}
          onCollapse={() => dispatch({ kind: 'fold' })}
        />
      )}
      {state.mode === 'route' && (
        <RoutePanel
          ref={title}
          from={state.from ?? null}
          to={state.to ?? null}
          route={route}
          filePaths={filePaths}
          searchIndex={searchIndex}
          toRef={routeTo}
          onChange={onRouteFiles}
          onNextPath={() => dispatch({ kind: 'next-path' })}
          onStop={onRouteStop}
          onBack={() => dispatch({ kind: 'questions' })}
          onClear={() => dispatch({ kind: 'questions' })}
          onCollapse={() => dispatch({ kind: 'fold' })}
        />
      )}
      {state.mode === 'begin' && (
        <StartPanel
          ref={title}
          list={start}
          active={state.row ?? null}
          listRef={answerRows}
          onActive={(row) => dispatch({ kind: 'begin', row })}
          onOpen={onStartOpen}
          onBack={() => dispatch({ kind: 'questions' })}
          onCollapse={() => dispatch({ kind: 'fold' })}
        />
      )}
      {state.mode === 'cycles' && (
        <CyclesPanel
          ref={title}
          cycles={cycles}
          chosen={state.cycle ?? null}
          filePaths={filePaths}
          onChoose={(cycle) => dispatch({ kind: 'cycles', cycle })}
          onFile={onCycleFile}
          onBack={() => dispatch({ kind: 'questions' })}
          onCollapse={() => dispatch({ kind: 'fold' })}
        />
      )}
      {state.mode === 'isolated' && (
        <IsolatedPanel
          ref={title}
          list={isolated}
          filePaths={filePaths}
          fileLengths={fileLengths}
          pick={state.pick ?? null}
          listRef={answerRows}
          onActive={(file) => dispatch({ kind: 'isolated', file })}
          onOpen={onIsolatedOpen}
          onBack={() => dispatch({ kind: 'questions' })}
          onCollapse={() => dispatch({ kind: 'fold' })}
        />
      )}
      {state.mode === 'layers' && (
        <LayersPanel
          ref={title}
          layers={layers}
          chosen={state.pair ?? null}
          listed={state.imports === true}
          filePaths={filePaths}
          folderPaths={folderPaths}
          listRef={answerRows}
          onChoose={(pair) => dispatch({ kind: 'layers', pair })}
          onList={(pair, imports) => dispatch({ kind: 'layers', pair, imports })}
          onOpen={onLayersOpen}
          onBack={() => dispatch({ kind: 'questions' })}
          onCollapse={() => dispatch({ kind: 'fold' })}
        />
      )}
      {state.mode === 'touring' && text && (
        <TourPanel
          ref={title}
          text={text}
          step={state.step}
          steps={steps}
          repoName={repoName}
          playing={state.playing}
          onPlayPause={() => dispatch({ kind: 'toggle' })}
          onBack={() => dispatch({ kind: 'back' })}
          onNext={() => dispatch({ kind: 'next' })}
          onSkip={() => dispatch({ kind: 'fold' })}
          onChip={onChip}
        />
      )}
    </div>
  )
}
