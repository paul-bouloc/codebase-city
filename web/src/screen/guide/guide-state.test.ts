import { describe, expect, it } from 'vitest'
import {
  FOLDED,
  type GuideMode,
  type GuideState,
  isAnswer,
  nextGuide,
  tourLength,
} from './guide-state'

const at = (step: number, playing = true): GuideState => ({ mode: 'touring', step, playing })
const OPEN: GuideState = { mode: 'open', step: 0, playing: false }

describe('nextGuide', () => {
  it('opens, starts the tour playing from its first step, and folds', () => {
    expect(nextGuide(FOLDED, { kind: 'open' }, 9)).toEqual(OPEN)
    expect(nextGuide(OPEN, { kind: 'start' }, 9)).toEqual(at(0))
    expect(nextGuide(at(4), { kind: 'fold' }, 9)).toEqual(FOLDED)
  })

  it('goes forward and back within the tour, playing or paused as it was', () => {
    expect(nextGuide(at(0), { kind: 'next' }, 9)).toEqual(at(1))
    expect(nextGuide(at(1), { kind: 'back' }, 9)).toEqual(at(0))
    expect(nextGuide(at(0), { kind: 'back' }, 9)).toEqual(at(0))
    expect(nextGuide(at(3, false), { kind: 'next' }, 9)).toEqual(at(4, false))
    expect(nextGuide(at(3, false), { kind: 'back' }, 9)).toEqual(at(2, false))
  })

  it('folds after the last step: Done', () => {
    expect(nextGuide(at(8), { kind: 'next' }, 9)).toEqual(FOLDED)
  })

  it('moves nothing when no tour plays', () => {
    expect(nextGuide(FOLDED, { kind: 'next' }, 9)).toEqual(FOLDED)
    expect(nextGuide(FOLDED, { kind: 'start' }, 0)).toEqual(FOLDED)
    expect(nextGuide(OPEN, { kind: 'pause' }, 9)).toEqual(OPEN)
    expect(nextGuide(FOLDED, { kind: 'advance' }, 9)).toEqual(FOLDED)
  })

  it('pauses on the same step', () => {
    expect(nextGuide(at(2), { kind: 'pause' }, 9)).toEqual(at(2, false))
    const paused = at(2, false)
    expect(nextGuide(paused, { kind: 'pause' }, 9)).toBe(paused)
  })

  it('toggles with Space, and starts the tour when none is on', () => {
    expect(nextGuide(at(2), { kind: 'toggle' }, 9)).toEqual(at(2, false))
    expect(nextGuide(at(2, false), { kind: 'toggle' }, 9)).toEqual(at(2))
    expect(nextGuide(FOLDED, { kind: 'toggle' }, 9)).toEqual(at(0))
    expect(nextGuide(OPEN, { kind: 'toggle' }, 9)).toEqual(at(0))
  })

  it('answers what depends on a file, and goes back to the questions', () => {
    const impact = nextGuide(OPEN, { kind: 'impact', file: 'src/a.ts' }, 9)
    expect(impact).toEqual({ mode: 'impact', step: 0, playing: false, file: 'src/a.ts' })
    expect(nextGuide(impact, { kind: 'impact', file: null }, 9)).toEqual({
      mode: 'impact',
      step: 0,
      playing: false,
    })
    expect(nextGuide(impact, { kind: 'questions' }, 9)).toEqual(OPEN)
    expect(nextGuide(at(2), { kind: 'questions' }, 9)).toEqual(at(2))
    expect(nextGuide(impact, { kind: 'next' }, 9)).toBe(impact)
    expect(nextGuide(impact, { kind: 'toggle' }, 9)).toEqual(at(0))
  })

  it('lists the dependents of a file chosen, and goes back to the answer', () => {
    const impact: GuideState = { mode: 'impact', step: 0, playing: false, file: 'src/a.ts' }
    const list = nextGuide(impact, { kind: 'list' }, 9)
    expect(list).toEqual({ ...impact, list: true })
    expect(nextGuide(list, { kind: 'list' }, 9)).toBe(list)
    expect(nextGuide(list, { kind: 'answer' }, 9)).toEqual(impact)
    expect(nextGuide(list, { kind: 'questions' }, 9)).toEqual(OPEN)
    // Nothing to list without a file, and no answer to go back to outside the list.
    const empty: GuideState = { mode: 'impact', step: 0, playing: false }
    expect(nextGuide(empty, { kind: 'list' }, 9)).toBe(empty)
    expect(nextGuide(impact, { kind: 'answer' }, 9)).toBe(impact)
  })

  it('marks the active row of the list, and shows its way to the file', () => {
    const list: GuideState = { mode: 'impact', step: 0, playing: false, file: 'a.ts', list: true }
    const picked = nextGuide(list, { kind: 'pick', file: 'b.ts' }, 9)
    expect(picked).toEqual({ ...list, pick: 'b.ts' })
    expect(nextGuide(picked, { kind: 'pick', file: 'b.ts' }, 9)).toBe(picked)
    const chained = nextGuide(picked, { kind: 'pick', file: 'b.ts', chain: true }, 9)
    expect(chained).toEqual({ ...list, pick: 'b.ts', chain: true })
    // Another row drops the way; none drops both.
    expect(nextGuide(chained, { kind: 'pick', file: 'c.ts' }, 9)).toEqual({ ...list, pick: 'c.ts' })
    expect(nextGuide(chained, { kind: 'pick', file: null, chain: true }, 9)).toEqual(list)
    // Back to the answer, the row goes with the list.
    expect(nextGuide(chained, { kind: 'answer' }, 9)).toEqual({
      mode: 'impact',
      step: 0,
      playing: false,
      file: 'a.ts',
    })
    const impact: GuideState = { mode: 'impact', step: 0, playing: false, file: 'a.ts' }
    expect(nextGuide(impact, { kind: 'pick', file: 'b.ts' }, 9)).toBe(impact)
  })

  it('answers how a file reaches another, and goes round its shortest paths', () => {
    const route = nextGuide(OPEN, { kind: 'route', from: 'a.ts', to: 'b.ts' }, 9)
    expect(route).toEqual({ mode: 'route', step: 0, playing: false, from: 'a.ts', to: 'b.ts' })
    expect(nextGuide(route, { kind: 'next-path' }, 9)).toEqual({ ...route, path: 1 })
    expect(nextGuide(OPEN, { kind: 'next-path' }, 9)).toBe(OPEN)
    expect(nextGuide(route, { kind: 'route', from: 'b.ts', to: 'a.ts' }, 9)).toEqual({
      ...route,
      from: 'b.ts',
      to: 'a.ts',
    })
    expect(nextGuide(route, { kind: 'questions' }, 9)).toEqual(OPEN)
  })

  it('answers where the cycles are, one of them on show', () => {
    const cycles = nextGuide(OPEN, { kind: 'cycles', cycle: 2 }, 9)
    expect(cycles).toEqual({ mode: 'cycles', step: 0, playing: false, cycle: 2 })
    expect(nextGuide(cycles, { kind: 'cycles', cycle: 0 }, 9)).toEqual({ ...cycles, cycle: 0 })
    expect(nextGuide(OPEN, { kind: 'cycles', cycle: null }, 9)).toEqual({
      mode: 'cycles',
      step: 0,
      playing: false,
    })
    expect(nextGuide(cycles, { kind: 'questions' }, 9)).toEqual(OPEN)
  })

  it('answers where to start, one row active, without starting the tour', () => {
    const begin = nextGuide(OPEN, { kind: 'begin', row: 0 }, 9)
    expect(begin).toEqual({ mode: 'begin', step: 0, playing: false, row: 0 })
    expect(nextGuide(begin, { kind: 'begin', row: 3 }, 9)).toEqual({ ...begin, row: 3 })
    // The same row again changes nothing: no render for a key held at the end of the list
    expect(nextGuide(begin, { kind: 'begin', row: 0 }, 9)).toBe(begin)
    expect(nextGuide(OPEN, { kind: 'begin', row: null }, 9)).toEqual({
      mode: 'begin',
      step: 0,
      playing: false,
    })
    expect(nextGuide(begin, { kind: 'questions' }, 9)).toEqual(OPEN)
  })

  it('answers which files are isolated, one of them active or none', () => {
    const isolated = nextGuide(OPEN, { kind: 'isolated', file: 'src/a.ts' }, 9)
    expect(isolated).toEqual({ mode: 'isolated', step: 0, playing: false, pick: 'src/a.ts' })
    expect(nextGuide(isolated, { kind: 'isolated', file: 'src/a.ts' }, 9)).toBe(isolated)
    // An island's row active: no file
    expect(nextGuide(isolated, { kind: 'isolated', file: null }, 9)).toEqual({
      mode: 'isolated',
      step: 0,
      playing: false,
    })
    expect(nextGuide(isolated, { kind: 'questions' }, 9)).toEqual(OPEN)
  })

  it('answers what breaks the layers, one pair on show, its imports listed or not', () => {
    const pairs = nextGuide(OPEN, { kind: 'layers', pair: 2 }, 9)
    expect(pairs).toEqual({ mode: 'layers', step: 0, playing: false, pair: 2 })
    expect(nextGuide(pairs, { kind: 'layers', pair: 2 }, 9)).toBe(pairs)
    const listed = nextGuide(pairs, { kind: 'layers', pair: 2, imports: true }, 9)
    expect(listed).toEqual({ mode: 'layers', step: 0, playing: false, pair: 2, imports: true })
    expect(nextGuide(listed, { kind: 'layers', pair: 2 }, 9)).toEqual(pairs)
    // A city where no import goes up: no pair, nothing to list
    expect(nextGuide(OPEN, { kind: 'layers', pair: null, imports: true }, 9)).toEqual({
      mode: 'layers',
      step: 0,
      playing: false,
    })
    expect(nextGuide(listed, { kind: 'questions' }, 9)).toEqual(OPEN)
  })

  it('tells an answer from the other modes', () => {
    expect(
      ['begin', 'impact', 'route', 'cycles', 'isolated', 'layers'].every((mode) =>
        isAnswer(mode as GuideMode),
      ),
    ).toBe(true)
    expect(['folded', 'open', 'touring'].some((mode) => isAnswer(mode as GuideMode))).toBe(false)
  })

  it('leaves a route without its end when both are the same file, or without either', () => {
    expect(nextGuide(OPEN, { kind: 'route', from: 'a.ts', to: 'a.ts' }, 9)).toEqual({
      mode: 'route',
      step: 0,
      playing: false,
      from: 'a.ts',
    })
    expect(nextGuide(OPEN, { kind: 'route', from: null, to: null }, 9)).toEqual({
      mode: 'route',
      step: 0,
      playing: false,
    })
  })

  it('advances when a step is up, only while playing, and stops on the last step', () => {
    expect(nextGuide(at(2), { kind: 'advance' }, 9)).toEqual(at(3))
    expect(nextGuide(at(2, false), { kind: 'advance' }, 9)).toEqual(at(2, false))
    expect(nextGuide(at(8), { kind: 'advance' }, 9)).toEqual(at(8, false))
  })
})

describe('tourLength', () => {
  it('adds up the steps’ time, to the minute', () => {
    expect(tourLength(Array(9).fill(12))).toBe('9 steps · about 2 min')
    expect(tourLength([12])).toBe('1 step · about 1 min')
    expect(tourLength([20, 25, 12, 12, 18, 25, 25, 14])).toBe('8 steps · about 3 min')
  })
})
