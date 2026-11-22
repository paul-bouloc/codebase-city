import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CityEngine } from '../../city/engine/city-engine'
import type { GuidePaths } from '../../city/interaction/city-guide'
import { guideView, targetsView } from '../../guide/guide-view'
import { isTourKeyTarget, isTourSpaceTarget } from '../keys/screen-keys'
import type { ResultIndex } from '../result-index'
import { guideFrame, guidePaths } from './guide-paths'
import {
  FOLDED,
  type GuideAction,
  type GuideState,
  isAnswer,
  nextGuide,
  tourLength,
} from './guide-state'
import { type CycleList, type CycleRow, cycleList } from './questions/cycles'
import { type Dependents, dependentsOf } from './questions/dependents'
import { type Impact, impactOf } from './questions/impact'
import { type IsolatedList, isolatedList } from './questions/isolated'
import { type LayerPair, type LayerPairs, layerPairs, UPWARD_ARCS } from './questions/layers'
import { type Route, routeFinder, routeOf } from './questions/route'
import { type StartList, startList, startRows } from './questions/start'
import { conductorReason, entryReason } from './questions/start-text'
import { type TourContext, type TourText, tourContext } from './tour/tour-spans'
import { tourNote, tourText } from './tour/tour-text'
import {
  clockDue,
  clockLeft,
  clockSpent,
  pauseClock,
  resumeClock,
  type StepClock,
  startClock,
  stepSeconds,
} from './tour-clock'
import { fitShots, nextShotLeft, shotAt, shotStartLeft, tourShots } from './tour-shots'
import { useLessMotion } from './use-less-motion'

/**
 * Pixels the tour's panel, or an answer's, keeps clear on the left of the city: the camera frames
 * right of them.
 */
const TOUR_INSET = 520

/** A step of the guide's tour on show: what it puts forward, and its labels' notes by path. */
export interface ScreenGuide {
  paths: GuidePaths
  notes: ReadonlyMap<string, string>
}

export interface Guide {
  state: GuideState
  dispatch: (action: GuideAction) => void
  /** "9 steps · about 2 min", or null for a city without a tour. */
  length: string | null
  /** The step on show, while touring. */
  text: TourText | null
  /** What the city shows of it. */
  shown: ScreenGuide | null
  steps: number
  /** What depends on the file asked about, while that answer is on show. */
  impact: Impact | null
  /** Its dependents, while they are listed. */
  dependents: Dependents | null
  /** How a file reaches another, while that answer is on show with both files chosen. */
  route: Route | null
  /** The city's cycles, the biggest first. */
  cycles: CycleList
  /** The cycle on show, while that answer is. */
  cycle: CycleRow | null
  /** Where to start reading the city: its entry points, then its conductors. */
  start: StartList
  /** The files nothing imports and that import nothing, by island. */
  isolated: IsolatedList
  /** The pairs of islands whose imports go up the layers, the most first. */
  layers: LayerPairs
  /** The pair on show, while that answer is. */
  pair: LayerPair | null
  /**
   * The paths the camera frames for the answer on show: the file, then what depends on it, the
   * files of a route, or those of a cycle.
   */
  answerFrame: readonly string[] | null
  /** The way the list's active row reaches the file asked about, once asked: the camera frames it. */
  chainFrame: readonly string[] | null
}

/**
 * The guide of a city: folded, open, or touring, with what each step says and shows. The state
 * is the caller's when it passes one (development), the guide's own otherwise; so is the shot
 * the first step on show opens on, from 0.
 */
export function useGuide(
  engine: CityEngine | null,
  index: ResultIndex,
  controlled?: GuideState,
  onChange?: (state: GuideState) => void,
  startShot?: number,
): Guide {
  const [own, setOwn] = useState<GuideState>(FOLDED)
  const steps = index.result.tour.steps
  // A step the tour does not have (another city) folds the guide.
  const kept = controlled ?? own
  const state = kept.mode === 'touring' && kept.step >= steps.length ? FOLDED : kept
  const context = useMemo<TourContext>(() => tourContext(index), [index])
  // What each step says and shows, the shots the camera takes of it (one with less motion), and
  // how long it stays on show when the tour plays.
  const texts = useMemo(() => steps.map((step) => tourText(context, step)), [steps, context])
  const lessMotion = useLessMotion()
  const plans = useMemo(
    () =>
      steps.map((step) => {
        const view = guideView(index.result, step)
        const shots = lessMotion ? [guideFrame(view, index)] : tourShots(step, view, index)
        return { view, shots }
      }),
    [steps, index, lessMotion],
  )
  const seconds = useMemo(
    () => texts.map((text, at) => stepSeconds(text, plans[at]?.shots.length)),
    [texts, plans],
  )

  // Actions in a row, faster than renders (a key held down), each start from the one before.
  const latest = useRef(state)
  latest.current = state
  const dispatch = useCallback(
    (action: GuideAction) => {
      const next = nextGuide(latest.current, action, steps.length)
      if (next !== latest.current) {
        latest.current = next
        setOwn(next)
        onChange?.(next)
      }
    },
    [steps.length, onChange],
  )

  const step = state.mode === 'touring' ? (steps[state.step] ?? null) : null
  const text = state.mode === 'touring' ? (texts[state.step] ?? null) : null
  const plan = state.mode === 'touring' ? (plans[state.step] ?? null) : null
  const tourShown = useMemo(() => {
    if (!step || !plan) {
      return null
    }
    const { view } = plan
    const note = tourNote(context, step)
    return {
      paths: guidePaths(view, index),
      notes: new Map(
        view.labelled.flatMap((file) => index.filePaths[file] ?? []).map((path) => [path, note]),
      ),
    }
  }, [step, plan, index, context])

  // Where to start: every entry point and conductor in the Guide state, as a step of the tour
  // shows them, the active row's label over its roof. All of them are worked out once as the
  // answer opens; going through the rows moves the label alone.
  const start = useMemo(() => startList(index), [index])
  const startPlaces = useMemo(() => startRows(start), [start])
  const beginning = state.mode === 'begin'
  const beginRow = beginning ? (state.row ?? null) : null
  const startView = useMemo(
    () =>
      beginning
        ? targetsView(
            index.result,
            startPlaces.map((row) => row.target),
            null,
          )
        : null,
    [beginning, startPlaces, index],
  )
  const startPaths = useMemo(
    () => (startView ? guidePaths(startView, index) : null),
    [startView, index],
  )
  const beginShown = useMemo(() => {
    if (!startPaths) {
      return null
    }
    const row = beginRow === null ? undefined : startPlaces[beginRow]
    if (row === undefined) {
      return { paths: startPaths, notes: new Map<string, string>() }
    }
    // The file that stands for the row: itself, or the largest of its Go package
    const labelled = targetsView(index.result, [row.target], 0).labelled.flatMap(
      (file) => index.filePaths[file] ?? [],
    )
    const note = row.kind === 'entry' ? entryReason(row).reason : conductorReason(row.dependencies)
    return {
      paths: { ...startPaths, labelled },
      notes: new Map(labelled.map((path) => [path, note])),
    }
  }, [startPaths, beginRow, startPlaces, index])
  // All of them framed as the answer opens, beside the panel.
  const startFrame = useMemo(
    () => (startView ? guideFrame(startView, index) : null),
    [startView, index],
  )

  // The isolated files: all of them in the Guide state, without pins (there may be hundreds),
  // the rest faded. The active one is marked in ink as a dependent of the list is, below.
  const isolated = useMemo(
    () =>
      isolatedList(
        index.result,
        context.islandNames,
        index.result.islands.dir.map((dir) => index.folderPaths[dir] ?? '/'),
      ),
    [index, context],
  )
  const isolating = state.mode === 'isolated'
  const isolatedFrame = useMemo(
    () =>
      isolating && isolated.files > 0
        ? isolated.islands.flatMap((island) =>
            island.files.map((file) => index.filePaths[file] ?? ''),
          )
        : null,
    [isolating, isolated, index],
  )
  const isolatedShown = useMemo<ScreenGuide | null>(
    () =>
      isolatedFrame && {
        paths: {
          files: isolatedFrame,
          pinned: [],
          labelled: [],
          folders: [],
          units: [],
          links: [],
          fade: 'all',
          cycle: null,
        },
        notes: new Map(),
      },
    [isolatedFrame],
  )
  const shown = tourShown ?? beginShown ?? isolatedShown
  const listFrame = startFrame ?? isolatedFrame

  // What the camera frames of the step, one shot after the other, as many as its time holds.
  const stepLength = state.mode === 'touring' ? (seconds[state.step] ?? 0) : 0
  const shots = useMemo(() => (plan ? fitShots(plan.shots, stepLength) : null), [plan, stepLength])
  // The shot on show, kept with the step and shots it belongs to: a new step opens on its first.
  const [onShow, setOnShow] = useState<{
    step: number
    shots: readonly string[][]
    shot: number
  } | null>(null)
  const shot = onShow?.step === state.step && onShow.shots === shots ? onShow.shot : 0
  const frame = shots?.[shot] ?? null

  const touring = state.mode === 'touring'
  const aside = touring || isAnswer(state.mode)
  useEffect(() => {
    engine?.setLeftInset(aside ? TOUR_INSET : 0)
  }, [engine, aside])
  // After the room the panel takes is known.
  useEffect(() => {
    if (listFrame && listFrame.length > 0) {
      engine?.frameAll(listFrame)
    }
  }, [engine, listFrame])

  // What depends on the file asked about: kept in colour in the city.
  const impactFile =
    state.mode === 'impact' && state.file !== undefined ? index.fileAt(state.file) : undefined
  const impact = useMemo(
    () => (impactFile === undefined ? null : impactOf(context, impactFile)),
    [context, impactFile],
  )
  // Its dependents, listed: each one's distance worked out once the list opens.
  const listed = state.mode === 'impact' && state.list === true
  const dependents = useMemo(
    () => (impact && listed ? dependentsOf(index, impact) : null),
    [index, impact, listed],
  )
  // The list's active row, in ink in the city, and once asked how it reaches the file; or the
  // isolated file active.
  const pick = listed || isolating ? state.pick : undefined
  const pickFile = pick === undefined ? undefined : index.fileAt(pick)
  const chained = listed && state.chain === true
  const chain = useMemo(() => {
    if (!impact || pickFile === undefined || !chained) {
      return null
    }
    const way = routeOf(context, pickFile, impact.file)
    return way.kind === 'found' ? way.files.map((file) => index.filePaths[file] ?? '') : null
  }, [context, index, impact, pickFile, chained])
  // How a file reaches another: its path drawn in the city.
  const routeFrom =
    state.mode === 'route' && state.from !== undefined ? index.fileAt(state.from) : undefined
  const routeTo =
    state.mode === 'route' && state.to !== undefined ? index.fileAt(state.to) : undefined
  const routeChoice = state.mode === 'route' ? (state.path ?? 0) : 0
  // Searched once for its two files; the next shortest path only walks back along it.
  const findRoute = useMemo(
    () =>
      routeFrom === undefined || routeTo === undefined || routeFrom === routeTo
        ? null
        : routeFinder(context, routeFrom, routeTo),
    [context, routeFrom, routeTo],
  )
  const route = useMemo(() => findRoute?.(routeChoice) ?? null, [findRoute, routeChoice])
  // The cycles, listed once per city; the one chosen is drawn in the city.
  const cycles = useMemo(() => cycleList(context), [context])
  const cycle =
    state.mode === 'cycles' && state.cycle !== undefined
      ? (cycles.cycles[state.cycle] ?? null)
      : null

  // What breaks the layers: the pairs, listed once per city; the one chosen is drawn in the city.
  const islandFolders = useMemo(
    () => index.result.islands.dir.map((dir) => index.folderPaths[dir] ?? '/'),
    [index],
  )
  const layers = useMemo(
    () => layerPairs(index.result, context.islandNames, index.filePaths, index.folderPaths),
    [index, context],
  )
  const pair =
    state.mode === 'layers' && state.pair !== undefined ? (layers.pairs[state.pair] ?? null) : null
  // A package imported keeps all its files in colour.
  const filesIn = useMemo(() => {
    const held = new Map<number, number[]>()
    index.result.files.dir.forEach((dir, file) => {
      const files = held.get(dir)
      if (files) {
        files.push(file)
      } else {
        held.set(dir, [file])
      }
    })
    return held
  }, [index])

  // What the answer keeps in colour in the city, and what the camera frames of it, beside the
  // panel: the screen frames it once the selection it reads from the address has moved the
  // camera, if it did. A route not found leaves the city as it is.
  // An impact's files keep one array whatever its list does: the camera stays.
  const impactKept = useMemo(
    () => impact && [impact.file, ...impact.dependents].map((file) => index.filePaths[file] ?? ''),
    [index, impact],
  )
  const answer = useMemo(() => {
    const paths = (files: readonly number[]) => files.map((file) => index.filePaths[file] ?? '')
    if (impactKept) {
      return { kept: impactKept, labelled: impactKept[0] ?? '' }
    }
    if (route?.kind === 'found') {
      const files = paths(route.files)
      return { kept: files, route: files }
    }
    if (cycle) {
      const members = paths(cycle.members)
      return { kept: members, cycle: { members, loop: paths(cycle.loop) } }
    }
    if (pair) {
      const kept = new Set<number>()
      for (const each of pair.imports) {
        kept.add(each.from)
        for (const file of 'file' in each.to ? [each.to.file] : (filesIn.get(each.to.dir) ?? [])) {
          kept.add(file)
        }
      }
      const target = (to: { file: number } | { dir: number }) =>
        'file' in to ? (index.filePaths[to.file] ?? '') : (index.folderPaths[to.dir] ?? '')
      return {
        kept: paths([...kept]),
        upward: {
          from: islandFolders[pair.from] ?? '/',
          to: islandFolders[pair.to] ?? '/',
          arcs: pair.imports
            .slice(0, UPWARD_ARCS)
            .map((each): [string, string] => [index.filePaths[each.from] ?? '', target(each.to)]),
        },
      }
    }
    return null
  }, [index, impactKept, route, cycle, pair, filesIn, islandFolders])
  useEffect(() => {
    engine?.showAnswer(answer)
  }, [engine, answer])
  // The list's active row, and its way once asked, apart from the answer: going through the rows
  // leaves the rest of the city as it is.
  const marked = useMemo(() => chain ?? (pick === undefined ? null : [pick]), [chain, pick])
  useEffect(() => {
    engine?.showChain(marked)
  }, [engine, marked])
  const answerFrame = answer?.kept ?? null

  // Each shot of a step frames what it shows, beside the panel.
  useEffect(() => {
    if (frame) {
      engine?.frameTour(frame)
    }
  }, [engine, frame])

  // A playing step goes on to the next when its time is up; a pause keeps what was left of it.
  // Another city's step of the same rank starts its own clock. Its shots follow the same clock.
  const clock = useRef<{ seconds: readonly number[]; step: number; clock: StepClock } | null>(null)
  const pendingShot = useRef(startShot)
  useEffect(() => {
    if (!touring || !shots) {
      clock.current = null
      return
    }
    const now = performance.now()
    // The last step, its time run out, plays again from the start.
    const kept =
      clock.current?.step === state.step &&
      clock.current.seconds === seconds &&
      !clockSpent(clock.current.clock)
        ? clock.current.clock
        : null
    const length = seconds[state.step] ?? 0
    const count = shots.length
    // The step the address opens on starts on the shot it names.
    const opening = pendingShot.current
    pendingShot.current = undefined
    const fresh =
      kept ??
      (opening === undefined
        ? startClock(length, now)
        : { left: shotStartLeft(count, length, Math.min(opening, count - 1)), since: now })
    const next = state.playing ? resumeClock(fresh, now) : pauseClock(fresh, now)
    clock.current = { seconds, step: state.step, clock: next }

    let shotTimer: number | undefined
    const showShot = () => {
      const left = clockLeft(next, performance.now())
      const shot = shotAt(count, length, left)
      setOnShow({ step: state.step, shots, shot })
      const nextLeft = nextShotLeft(count, length, shot)
      if (next.since !== null && nextLeft !== null) {
        shotTimer = window.setTimeout(showShot, Math.max(0, left - nextLeft))
      }
    }
    showShot()

    const due = clockDue(next)
    const timer =
      due === null
        ? undefined
        : window.setTimeout(() => dispatch({ kind: 'advance' }), Math.max(0, due - now))
    return () => {
      window.clearTimeout(timer)
      window.clearTimeout(shotTimer)
    }
  }, [touring, state.step, state.playing, seconds, shots, dispatch])

  // ← and → go back and on, while touring, from the page, the city or the guide. Space pauses or
  // plays, and starts a tour when none is on; a button with the focus is pressed by it instead.
  useEffect(() => {
    const plain = (event: KeyboardEvent) =>
      !event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.altKey
    // A city without a tour leaves Space alone.
    const space = (event: KeyboardEvent) =>
      event.code === 'Space' &&
      !event.shiftKey &&
      steps.length > 0 &&
      plain(event) &&
      isTourSpaceTarget(event.target)
    const handleKey = (event: KeyboardEvent) => {
      if (space(event)) {
        event.preventDefault()
        if (!event.repeat) {
          dispatch({ kind: 'toggle' })
        }
      } else if (
        touring &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
        plain(event) &&
        isTourKeyTarget(event.target)
      ) {
        event.preventDefault()
        dispatch({ kind: event.key === 'ArrowLeft' ? 'back' : 'next' })
      }
    }
    // The pill would be pressed when Space comes up: it starts the tour, it does not just open.
    const handleKeyUp = (event: KeyboardEvent) => {
      if (space(event)) {
        event.preventDefault()
      }
    }
    window.addEventListener('keydown', handleKey)
    window.addEventListener('keyup', handleKeyUp)
    return () => {
      window.removeEventListener('keydown', handleKey)
      window.removeEventListener('keyup', handleKeyUp)
    }
  }, [touring, dispatch, steps.length])

  return {
    state,
    dispatch,
    length: seconds.length > 0 ? tourLength(seconds) : null,
    text,
    shown,
    steps: steps.length,
    impact,
    dependents,
    route,
    cycles,
    cycle,
    start,
    isolated,
    layers,
    pair,
    answerFrame,
    chainFrame: chain,
  }
}
