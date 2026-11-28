import type { CityLayout } from '../../src/city/world/layout'

/** The stages of the city rising beside a build's progress, as `?stage=` shows them. */
export type Stage = 'islands' | 'first' | 'full'

export function isStage(value: string | null): value is Stage {
  return value === 'islands' || value === 'first' || value === 'full'
}

// About this share of the buildings stands at the second stage, under half their height: floors
// grow as complexity to the power 0.55, lines for the files the analyzer does not read.
const FIRST_SHARE = 0.6
const FIRST_COMPLEXITY = 0.2
const FIRST_LINES = 0.3

/** A stable draw in [0, 1) from a path, so a capture comes out the same each time. */
function draw(path: string): number {
  let hash = 2166136261
  for (let index = 0; index < path.length; index += 1) {
    hash = Math.imul(hash ^ path.charCodeAt(index), 16777619)
  }
  return (hash >>> 0) / 2 ** 32
}

/**
 * A city as it rises, for the progress captures: the islands alone, then the bridges and some
 * low buildings, then all of it. No flows: the analysis has not read the imports yet.
 */
export function stagedLayout(layout: CityLayout, stage: Stage): CityLayout {
  if (stage === 'full') {
    return { ...layout, imports: [], cycles: [] }
  }
  if (stage === 'islands') {
    return {
      ...layout,
      // Without their grids, the parcels stay bare: no trees on the lots to come.
      islands: layout.islands.map((island) => ({ ...island, lots: [], grids: [] })),
      links: [],
      imports: [],
      cycles: [],
    }
  }
  return {
    ...layout,
    islands: layout.islands.map((island) => ({
      ...island,
      lots: island.lots
        .filter((lot) => draw(lot.file.path ?? `${lot.x},${lot.y}`) < FIRST_SHARE)
        .map((lot) => ({
          ...lot,
          file: {
            ...lot.file,
            lines: Math.max(1, Math.round(lot.file.lines * FIRST_LINES)),
            complexity: lot.file.complexity * FIRST_COMPLEXITY,
          },
        })),
    })),
    imports: [],
    cycles: [],
  }
}
