import type { Paint } from '../../data/generated/Paint'
import type { ParcelNature } from '../../data/generated/ParcelNature'

// The colours of a city seen from above, those of its social preview: a canvas takes no CSS
// variable, and the server's tests check that both stay the same.
export const MAP_COLOURS = {
  sea: '#4F9DA2',
  shoal: '#6DB3B1',
  cliff: '#D2AE84',
  sand: '#F2E2BE',
  wood: '#A97C50',
  edge: '#B2D18E',
} as const

export const GROUND_COLOURS: Record<ParcelNature, string> = {
  normal: '#C5DFA4',
  tests: '#A9D08A',
  unanalyzed: '#E2DCCF',
}

export const PAINT_COLOURS: Record<Paint, string> = {
  t: '#5A8EDB',
  j: '#E2B23A',
  p: '#3572A5',
  g: '#00ADD8',
  s: '#CFC7B8',
  c: '#D9D5CC',
}
