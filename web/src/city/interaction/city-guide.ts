import { Group } from 'three'
import type { CityBuildings } from '../buildings/buildings'
import type { Cycle } from '../flows/cycles'
import type { IslandShape } from '../terrain/island-shape'
import type { CityLayout } from '../world/layout'
import type { Vec3 } from '../world/units'
import { type Area, AreaMark, areaOf, GUIDE_AREA } from './area-marks'
import { BuildingMarkSet } from './building-mark-set'
import { BuildingMark, GUIDE_MARK, GUIDE_PIN_MARK, roofPoint } from './building-marks'
import { CycleLoop } from './cycle-loop'
import { GuideRings } from './guide-rings'
import { GuideTies, guideTies } from './guide-ties'
import { type KeptAreas, keptInAreas } from './kept-areas'
import type { CityTargets } from './targets'

// What a step of the guide's tour puts forward in the city: buildings in Jade, folders ringed in
// Jade, a cycle's loop, and what fades around them.

/** What fades: nothing, all but what is put forward, or all but the folders ringed. */
export type GuideFade = 'none' | 'all' | 'others'

/** A unit of packages a step shows, as the city holds it. */
export interface CityGuideUnit {
  /** Its islands, the largest first. */
  islands: number[]
  /** Its parcel, for a package inside another's island. */
  parcel: { island: number; parcel: number } | null
  label: GuideUnitLabel | null
}

/** A link between two units a step shows: from the islands of the importing one to the other's. */
export interface CityGuideLink {
  /** The islands of the importing unit, the largest first. */
  from: number[]
  /** The island of the imported one: its own, or the one holding its parcel. */
  to: number
  label: GuideLinkLabel
}

export interface CityGuideView {
  /** Buildings in the Guide state. */
  buildings: readonly number[]
  /** Of those, the ones with a pin. */
  pinned: readonly number[]
  /** Of those, the ones whose label stands over their pin. */
  labelled: readonly number[]
  areas: readonly Area[]
  /** The units of packages on show; a unit the city shows nothing of is left out. */
  units: readonly CityGuideUnit[]
  /** The links between them; one with an end the city shows nothing of is left out. */
  links: readonly CityGuideLink[]
  fade: GuideFade
  cycle: Cycle | null
}

/** What the label of a unit of packages says. */
export interface GuideUnitLabel {
  name: string
  /** The line of figures over the name; none on a short label. */
  caption: string | null
}

/** What the count of a link says: "612 files" over "470 types only". */
export interface GuideLinkLabel {
  files: string
  /** None when no file imports types alone. */
  typeOnly: string | null
}

/** A link between two units a step shows, by the paths of their islands or parcels. */
export interface GuideLinkPaths {
  from: readonly string[]
  to: readonly string[]
  label: GuideLinkLabel
}

/** A unit of packages a step shows, by path: an app, a library, a group of apps, the root. */
export interface GuideUnitPaths {
  /** Its islands or its parcel, by the path of their folder. */
  folders: readonly string[]
  /** None past the labels a step has room for: its outline says enough. */
  label: GuideUnitLabel | null
}

/** What a step puts forward, by path: what the screen knows. */
export interface GuidePaths {
  files: readonly string[]
  pinned: readonly string[]
  labelled: readonly string[]
  /** Islands or parcels, by the path of their folder. */
  folders: readonly string[]
  /** The units of packages it shows, the largest first. */
  units: readonly GuideUnitPaths[]
  links: readonly GuideLinkPaths[]
  fade: GuideFade
  /** The path of a file of the cycle to draw, if any. */
  cycle: string | null
}

/** The view of these paths in a city; paths the city does not show are left out. */
export function cityGuideView(
  paths: GuidePaths,
  layout: CityLayout,
  targets: CityTargets,
  cycleOf: (building: number) => Cycle | undefined,
): CityGuideView {
  const building = (path: string) => {
    const target = targets.at(path)
    return target?.kind === 'building' ? [target.index] : []
  }
  const cycleAt = paths.cycle === null ? [] : building(paths.cycle)
  const lots = (island: number) => layout.islands[island]?.lots.length ?? 0
  // The islands of these folders, the largest first; a parcel stands for its island
  const islandsOf = (folders: readonly string[]) => {
    const islands = new Set<number>()
    for (const path of folders) {
      const target = targets.at(path)
      if (target?.kind === 'island' || target?.kind === 'parcel') {
        islands.add(target.island)
      }
    }
    return [...islands].sort((a, b) => lots(b) - lots(a))
  }
  return {
    buildings: paths.files.flatMap(building),
    pinned: paths.pinned.flatMap(building),
    labelled: paths.labelled.flatMap(building),
    areas: paths.folders.flatMap((path) => {
      const target = targets.at(path)
      const area = target && areaOf(layout, target)
      return area ? [area] : []
    }),
    units: paths.units.flatMap((unit) => {
      const islands: number[] = []
      let parcel: CityGuideUnit['parcel'] = null
      for (const path of unit.folders) {
        const target = targets.at(path)
        if (target?.kind === 'island') {
          islands.push(target.island)
        } else if (target?.kind === 'parcel') {
          parcel ??= { island: target.island, parcel: target.parcel }
        }
      }
      islands.sort((a, b) => lots(b) - lots(a))
      return islands.length > 0 || parcel ? [{ islands, parcel, label: unit.label }] : []
    }),
    links: paths.links.flatMap((link) => {
      const [to] = islandsOf(link.to)
      const from = islandsOf(link.from).filter((island) => island !== to)
      return to === undefined || from.length === 0 ? [] : [{ from, to, label: link.label }]
    }),
    fade: paths.fade,
    cycle: cycleAt[0] === undefined ? null : (cycleOf(cycleAt[0]) ?? null),
  }
}

/** A unit on more islands than this gets its outlines alone: ties and rings would net the sea. */
const MAX_MARKED_ISLANDS = 24

export class CityGuide {
  readonly group = new Group()
  private view: CityGuideView | null = null
  private selected: number | null = null
  /** The pinned buildings' marks, one each. */
  private marks: BuildingMark[] = []
  /** The others' marks, all in a few draws: there may be hundreds. */
  private readonly markSet: BuildingMarkSet
  private readonly areaMarks: AreaMark[] = []
  /** The cycle on show, with its loop. */
  private readonly cycle: CycleLoop
  private readonly ties: GuideTies
  /** The ties of the unit under the pointer, over the others. */
  private readonly litTies: GuideTies
  private lit: number | null = null
  private readonly rings: GuideRings

  constructor(
    private readonly layout: CityLayout,
    private readonly shapes: readonly IslandShape[],
    private readonly buildings: CityBuildings,
    private readonly pixelRatio: number,
  ) {
    this.cycle = new CycleLoop(buildings, pixelRatio)
    this.ties = new GuideTies(pixelRatio)
    this.litTies = new GuideTies(pixelRatio, true)
    this.rings = new GuideRings(pixelRatio)
    this.markSet = new BuildingMarkSet(GUIDE_MARK, pixelRatio)
    this.group.add(
      this.markSet.group,
      this.rings.group,
      this.ties.group,
      this.litTies.group,
      ...this.cycle.groups,
    )
  }

  get shown(): CityGuideView | null {
    return this.view
  }

  /** Shows what a step puts forward, or nothing. */
  show(view: CityGuideView | null): void {
    this.view = view
    for (const mark of this.areaMarks) {
      this.group.remove(mark.group)
      mark.dispose()
    }
    this.areaMarks.length = 0
    for (const area of view?.areas ?? []) {
      const mark = new AreaMark(GUIDE_AREA, this.pixelRatio)
      mark.show(area, this.shapes)
      this.areaMarks.push(mark)
      this.group.add(mark.group)
    }
    const units = view?.units ?? []
    const plateaux = (islands: readonly number[]) =>
      islands.flatMap((island) => this.layout.islands[island]?.plateau ?? [])
    const marked = units.filter((unit) => unit.islands.length <= MAX_MARKED_ISLANDS)
    this.rings.show(plateaux(marked.flatMap((unit) => unit.islands)))
    this.ties.show(marked.flatMap((unit) => guideTies(plateaux(unit.islands))))
    this.lit = null
    this.litTies.show([])
    this.cycle.show(view?.cycle ?? null)
    this.markBuildings()
  }

  /**
   * The island under the pointer, if any: the unit of several islands it is one of lights up, its
   * ties and its leaders.
   */
  setHovered(island: number | null): void {
    const units = this.view?.units ?? []
    const at =
      island === null
        ? -1
        : units.findIndex(
            (unit) =>
              unit.islands.length > 1 &&
              unit.islands.length <= MAX_MARKED_ISLANDS &&
              unit.islands.includes(island),
          )
    const lit = at < 0 ? null : at
    if (lit === this.lit) {
      return
    }
    this.lit = lit
    const islands = lit === null ? [] : (units[lit]?.islands ?? [])
    this.litTies.show(
      guideTies(islands.flatMap((each) => this.layout.islands[each]?.plateau ?? [])),
    )
  }

  /** The unit lit up under the pointer, by its index among those on show. */
  get litUnit(): number | null {
    return this.lit
  }

  /** The selected building, if any: its own marks stand in place of the guide's. */
  setSelected(index: number | null): void {
    if (index !== this.selected) {
      this.selected = index
      this.markBuildings()
    }
  }

  /** How many buildings carry a mark: those put forward, but the selected one. */
  get markedBuildings(): number {
    return this.marks.length + this.markSet.size
  }

  /** Whether this building is in the Guide state. */
  has(index: number): boolean {
    return this.view?.buildings.includes(index) ?? false
  }

  /** What keeps its colours while the rest fades; null when nothing fades. */
  kept(): KeptAreas | null {
    const view = this.view
    if (!view || view.fade === 'none') {
      return null
    }
    if (view.fade === 'others' && view.areas.length > 0) {
      const inAreas = keptInAreas(this.layout, this.buildings.placed, this.shapes, view.areas)
      const shown = new Set(view.buildings)
      return { ...inAreas, kept: (index) => shown.has(index) || inAreas.kept(index) }
    }
    const shown = new Set([...view.buildings, ...(view.cycle?.members ?? [])])
    return { kept: (index) => shown.has(index), trees: [1, 1, 0, 0] }
  }

  /** The roofs of the labelled buildings, where their pins stand. */
  labels(): { building: number; roof: Vec3 }[] {
    return (this.view?.labelled ?? []).map((building) => ({
      building,
      roof: this.roof(building),
    }))
  }

  dispose(): void {
    this.show(null)
    this.rings.dispose()
    this.ties.dispose()
    this.litTies.dispose()
    this.cycle.dispose()
    this.markSet.dispose()
  }

  private markBuildings(): void {
    for (const mark of this.marks) {
      this.group.remove(mark.group)
      mark.dispose()
    }
    const pinned = new Set(this.view?.pinned ?? [])
    const shown = (this.view?.buildings ?? []).flatMap((index) => {
      const placed = this.buildings.placed[index]
      return placed && index !== this.selected ? [{ index, placed }] : []
    })
    this.marks = shown.flatMap(({ index, placed }) => {
      if (!pinned.has(index)) {
        return []
      }
      const mark = new BuildingMark(GUIDE_PIN_MARK, this.pixelRatio)
      mark.show(placed)
      this.group.add(mark.group)
      return [mark]
    })
    this.markSet.show(shown.flatMap(({ index, placed }) => (pinned.has(index) ? [] : [placed])))
  }

  /** The building's highest point. */
  private roof(index: number): Vec3 {
    return roofPoint(this.buildings.placed[index])
  }
}
