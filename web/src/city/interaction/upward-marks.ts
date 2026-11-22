import { Group } from 'three'
import type { CityBuildings } from '../buildings/buildings'
import { upwardDrawing } from '../flows/selection-arcs'
import type { LinkEnd } from '../flows/selection-links'
import { ArcLayer } from '../render/arc-mesh'
import type { CityLayout } from '../world/layout'
import { BuildingMarkSet } from './building-mark-set'
import { UPWARD_MARK } from './building-marks'
import { arcEndPoint } from './selected-links'

/** Imports that go up the layers, each from the building of its file to what it imports. */
export interface UpwardOnShow {
  arcs: readonly (readonly [number, LinkEnd])[]
  /** The buildings at either end of them, a package's files for a package. */
  ends: readonly number[]
}

/**
 * The imports of a pair of islands that go up the layers, in the city: a Coral arc for each, its
 * two ends outlined in Coral, in a few draws whatever their number.
 */
export class UpwardMarks {
  readonly group = new Group()
  private readonly marks: BuildingMarkSet
  private readonly arcs: ArcLayer
  private shown: UpwardOnShow | null = null
  private ends: ReadonlySet<number> = new Set()
  private selected: number | null = null

  constructor(
    private readonly layout: CityLayout,
    private readonly buildings: CityBuildings,
    pixelRatio: number,
  ) {
    this.marks = new BuildingMarkSet(UPWARD_MARK, pixelRatio)
    this.arcs = new ArcLayer(pixelRatio)
    this.group.add(this.marks.group, this.arcs.group)
  }

  /** Whether this building is an end of the imports on show. */
  has(index: number): boolean {
    return this.ends.has(index)
  }

  /** Shows these imports, or none; the selected building keeps its own mark. */
  show(shown: UpwardOnShow | null, selected: number | null): void {
    this.shown = shown
    this.ends = new Set(shown?.ends)
    this.selected = selected
    this.mark()
    const at = (end: LinkEnd) => arcEndPoint(this.layout, this.buildings, end)
    this.arcs.show(
      shown && shown.arcs.length > 0
        ? upwardDrawing(shown.arcs.map(([from, to]) => [at({ building: from }), at(to)]))
        : null,
    )
  }

  /** The selected building, if any: its own mark stands in place of the Coral one. */
  setSelected(selected: number | null): void {
    if (selected !== this.selected) {
      this.selected = selected
      this.mark()
    }
  }

  dispose(): void {
    this.marks.dispose()
    this.arcs.dispose()
  }

  private mark(): void {
    const { placed } = this.buildings
    this.marks.show(
      this.shown?.ends.flatMap((index) => (index === this.selected ? [] : (placed[index] ?? []))) ??
        [],
    )
  }
}
