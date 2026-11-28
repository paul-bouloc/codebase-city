import { exactCount } from '../../ui/display/count-format'

/**
 * The city beside the hero: a capture of a spot that shows the app well, rendered by the engine
 * from a stored result. Its counts are that result's: change them along with the capture.
 */
export const HERO = {
  repo: 'excalidraw/excalidraw',
  files: 1040,
  islands: 19,
  alt: 'The excalidraw/excalidraw city: towers and houses on terraced islands, joined by a bridge and ferry lines',
} as const

function counted(count: number, one: string, many: string): string {
  return `${exactCount(count)} ${count === 1 ? one : many}`
}

/** "1,040 files · 19 islands". */
export function heroCaption(files: number, islands: number): string {
  return `${counted(files, 'file', 'files')} · ${counted(islands, 'island', 'islands')}`
}
