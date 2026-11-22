// What the guide shows: folded into its pill, open on its questions, a step of the tour, which
// plays on its own or waits, or the answer to a question.

export type GuideMode =
  | 'folded'
  | 'open'
  | 'touring'
  | 'begin'
  | 'impact'
  | 'route'
  | 'cycles'
  | 'isolated'
  | 'layers'

export interface GuideState {
  mode: GuideMode
  /** The step of the tour on show, while touring; a row of `tour.steps`. */
  step: number
  /** The tour goes on to the next step on its own, while touring. */
  playing: boolean
  /** The file whose impact is on show, by path; none while its field is empty. */
  file?: string
  /** The impact's dependents are listed. */
  list?: boolean
  /**
   * The dependent the list's active row stands for, or the isolated file active, by path: the
   * city marks it in ink.
   */
  pick?: string
  /** The city shows how that dependent reaches the file, and frames the way. */
  chain?: boolean
  /** The files a route goes from and to, by path; none while their field is empty. */
  from?: string
  to?: string
  /** Which of the route's shortest paths is on show, from 0. */
  path?: number
  /** The cycle on show, by its place in the list of cycles, the biggest first; none in a city without. */
  cycle?: number
  /**
   * Where to start: the active row, entry points then conductors, from 0; none in a city
   * without either.
   */
  row?: number
  /**
   * What breaks the layers: the pair of islands on show, by its place in the list, the most
   * imports first; none in a city where no import goes up.
   */
  pair?: number
  /** Its imports are listed. */
  imports?: boolean
}

export const FOLDED: GuideState = { mode: 'folded', step: 0, playing: false }

export type GuideAction =
  | { kind: 'open' }
  | { kind: 'fold' }
  /** The tour from its first step, playing. */
  | { kind: 'start' }
  | { kind: 'next' }
  | { kind: 'back' }
  | { kind: 'pause' }
  /** Space, or the Play/Pause button: pauses or plays the tour, or starts it when none is on. */
  | { kind: 'toggle' }
  /** A step's time is up: the next one, or a pause on the last. */
  | { kind: 'advance' }
  /** What depends on this file, or on none yet: its field is empty. */
  | { kind: 'impact'; file: string | null }
  /** The list of the impact's dependents, opened. */
  | { kind: 'list' }
  /** From the list back to the impact's answer. */
  | { kind: 'answer' }
  /** The list's active row, or none; `chain` shows how it reaches the file. */
  | { kind: 'pick'; file: string | null; chain?: boolean }
  /** How a file reaches another; either field may be empty. */
  | { kind: 'route'; from: string | null; to: string | null }
  /** The route's next shortest path. */
  | { kind: 'next-path' }
  /** The cycles of the city, this one on show; none in a city without. */
  | { kind: 'cycles'; cycle: number | null }
  /** Where to start, this row active; none in a city without entry points or conductors. */
  | { kind: 'begin'; row: number | null }
  /** The isolated files, this one active; none while an island's row is. */
  | { kind: 'isolated'; file: string | null }
  /** What breaks the layers, this pair on show, its imports listed or not. */
  | { kind: 'layers'; pair: number | null; imports?: boolean }
  /** From an answer back to the questions. */
  | { kind: 'questions' }

/** The guide after an action, the tour having `steps` steps; past the last one, it folds. */
export function nextGuide(state: GuideState, action: GuideAction, steps: number): GuideState {
  const touring = state.mode === 'touring'
  switch (action.kind) {
    case 'open':
      return { mode: 'open', step: 0, playing: false }
    case 'fold':
      return FOLDED
    case 'start':
      return steps > 0 ? { mode: 'touring', step: 0, playing: true } : state
    case 'next':
      if (!touring) {
        return state
      }
      return state.step + 1 < steps ? { ...state, step: state.step + 1 } : FOLDED
    case 'back':
      return touring && state.step > 0 ? { ...state, step: state.step - 1 } : state
    case 'pause':
      return touring && state.playing ? { ...state, playing: false } : state
    case 'toggle':
      return touring
        ? { ...state, playing: !state.playing }
        : nextGuide(state, { kind: 'start' }, steps)
    case 'advance':
      if (!touring || !state.playing) {
        return state
      }
      // The last step stays on show: the reader ends the tour.
      return state.step + 1 < steps
        ? { ...state, step: state.step + 1 }
        : { ...state, playing: false }
    case 'impact':
      return action.file === null
        ? { mode: 'impact', step: 0, playing: false }
        : { mode: 'impact', step: 0, playing: false, file: action.file }
    case 'list':
      return state.mode === 'impact' && state.file !== undefined && !state.list
        ? { mode: 'impact', step: 0, playing: false, file: state.file, list: true }
        : state
    case 'answer':
      return state.mode === 'impact' && state.list && state.file !== undefined
        ? { mode: 'impact', step: 0, playing: false, file: state.file }
        : state
    case 'pick': {
      if (state.mode !== 'impact' || !state.list || state.file === undefined) {
        return state
      }
      const chain = action.file !== null && action.chain === true
      if (state.pick === (action.file ?? undefined) && (state.chain ?? false) === chain) {
        return state
      }
      return {
        mode: 'impact',
        step: 0,
        playing: false,
        file: state.file,
        list: true,
        ...(action.file === null ? {} : { pick: action.file }),
        ...(chain ? { chain } : {}),
      }
    }
    case 'route': {
      // A file is never its own way: the field it ends at empties.
      const to = action.to === action.from ? null : action.to
      return {
        mode: 'route',
        step: 0,
        playing: false,
        ...(action.from === null ? {} : { from: action.from }),
        ...(to === null ? {} : { to }),
      }
    }
    case 'next-path':
      return state.mode === 'route' ? { ...state, path: (state.path ?? 0) + 1 } : state
    case 'cycles':
      return action.cycle === null
        ? { mode: 'cycles', step: 0, playing: false }
        : { mode: 'cycles', step: 0, playing: false, cycle: action.cycle }
    case 'begin':
      if (state.mode === 'begin' && state.row === (action.row ?? undefined)) {
        return state
      }
      return action.row === null
        ? { mode: 'begin', step: 0, playing: false }
        : { mode: 'begin', step: 0, playing: false, row: action.row }
    case 'isolated':
      if (state.mode === 'isolated' && state.pick === (action.file ?? undefined)) {
        return state
      }
      return action.file === null
        ? { mode: 'isolated', step: 0, playing: false }
        : { mode: 'isolated', step: 0, playing: false, pick: action.file }
    case 'layers': {
      const imports = action.pair !== null && action.imports === true
      if (
        state.mode === 'layers' &&
        state.pair === (action.pair ?? undefined) &&
        (state.imports ?? false) === imports
      ) {
        return state
      }
      return {
        mode: 'layers',
        step: 0,
        playing: false,
        ...(action.pair === null ? {} : { pair: action.pair }),
        ...(imports ? { imports } : {}),
      }
    }
    case 'questions':
      return isAnswer(state.mode) ? { mode: 'open', step: 0, playing: false } : state
  }
}

/** Whether the guide shows the answer to a question. */
export function isAnswer(mode: GuideMode): boolean {
  return (
    mode === 'begin' ||
    mode === 'impact' ||
    mode === 'route' ||
    mode === 'cycles' ||
    mode === 'isolated' ||
    mode === 'layers'
  )
}

/** "9 steps · about 2 min", from each step's seconds: rounded to the minute, never under one. */
export function tourLength(seconds: readonly number[]): string {
  const steps = seconds.length
  const total = seconds.reduce((sum, each) => sum + each, 0)
  const minutes = Math.max(1, Math.round(total / 60))
  return `${steps} ${steps === 1 ? 'step' : 'steps'} · about ${minutes} min`
}
