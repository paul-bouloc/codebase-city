import { Group } from 'three'
import { type CityBuildings, Highlight } from '../buildings/buildings'
import { CycleWayMarks, cycleWays, loopIslandPairs } from '../flows/cycle-ways'
import { type Cycle, loopThrough } from '../flows/cycles'
import { islandExtras } from '../flows/extra-ferries'
import { FolderLinkMarks, folderWays } from '../flows/folder-link-marks'
import { folderFlows } from '../flows/folder-links'
import type { GuideWayLink } from '../flows/guide-ways'
import type { CycleOnShow, Hub } from '../flows/selection-arcs'
import { gridKey, type LinkEnd, OPENED_ARCS } from '../flows/selection-links'
import { ArcLayer } from '../render/arc-mesh'
import type { Fading } from '../render/dimming'
import type { IslandShape } from '../terrain/island-shape'
import type { Port } from '../waterways/links'
import type { CityLayout } from '../world/layout'
import type { Vec3 } from '../world/units'
import { type Area, AreaMark, areaOf, HOVERED_AREA, SELECTED_AREA } from './area-marks'
import { BuildingMark, HOVERED_MARK, roofPoint, SELECTED_MARK } from './building-marks'
import { CityGuide, type CityGuideLink, type CityGuideView } from './city-guide'
import {
  type CityFlows,
  type CityItem,
  type CityListeners,
  type Pointed,
  sameTarget,
} from './city-items'
import { CycleLoop } from './cycle-loop'
import { DimFade } from './dim-fade'
import { type GuideLinkCount, GuideLinkWays } from './guide-link-ways'
import { HoverTiming } from './hover-timing'
import { type KeptAreas, keptInAreas } from './kept-areas'
import { OpenPort } from './open-port'
import type { CityTarget } from './picking'
import { CYCLE_RINGS, RingSet } from './rings'
import { RouteMarks } from './route-marks'
import { SelectedLinks } from './selected-links'
import { UpwardMarks } from './upward-marks'

/**
 * What the answer to one of the guide's questions shows, by building: what keeps its colours
 * while the rest fades, a file labelled over its roof, a route, and a cycle.
 */
export interface CityAnswer {
  kept: readonly number[]
  /** The file the answer is about, labelled: an impact's. */
  labelled?: number
  /** The files of a route, in import order: its ends in ink, Marine arcs from each to the next. */
  route?: readonly number[]
  /** A cycle: a red ring around each of its files, red arcs along its loop, its badge. */
  cycle?: CycleOnShow
  /**
   * A pair of islands whose imports go up the layers: its link in Coral, and a Coral arc for each
   * of these imports, from the importing building to the imported one or package's grid.
   */
  upward?: { link: GuideWayLink; arcs: readonly (readonly [number, LinkEnd])[] }
}

/** A file an answer labels, and the point over its roof where its label stands. */
export interface AnswerLabel {
  building: number
  roof: Vec3
  /** Past the most labels at once: each stop of a route is numbered. */
  free?: boolean
}

/**
 * Hover and selection in one city: which building or folder stands out, its marks, and how the
 * rest fades. It draws in `overlay`; the engine feeds it what the pointer meets.
 */
export class CityInteraction {
  readonly overlay = new Group()
  /** The arcs around a selected file. */
  readonly arcs: ArcLayer
  private readonly hoveredBuilding: BuildingMark
  private readonly selectedBuilding: BuildingMark
  private readonly hoveredArea: AreaMark
  private readonly selectedArea: AreaMark
  private readonly timing: HoverTiming<Pointed>
  private highlighted: Pointed | null = null
  private selected: CityTarget | null = null
  private routeFiles: readonly number[] | null = null
  /** A dependent of the file an answer labels, then its way to it (`showChain`). */
  private chainFiles: readonly number[] | null = null
  private answer: {
    kept: ReadonlySet<number>
    label: AnswerLabel | null
    cycle: CycleOnShow | null
    upward: CityAnswer['upward'] | null
  } | null = null
  /** The route of the answer on show, if it has one. */
  readonly route: RouteMarks
  /** The cycle of the answer on show, if it has one. */
  readonly answerCycle: CycleLoop
  /** The imports up the layers of the answer on show, if it has some. */
  readonly upward: UpwardMarks
  private pointer = { x: 0, y: 0 }
  private carded: Pointed | null = null
  private readonly dim: DimFade
  private readonly links: SelectedLinks
  /** The rings around the files of the selected file's cycle. */
  readonly cycleRings: RingSet
  /** The bridges and ferry lines the loop of the selected file's cycle takes between islands. */
  readonly cycleWays: CycleWayMarks
  /** The bridges and ferry lines of a selected folder. */
  readonly folderLinks: FolderLinkMarks
  /** The ports' badges, and the lines of the one open, if any. */
  readonly portBadges: ArcLayer
  readonly portLinks: FolderLinkMarks
  private readonly ports: OpenPort
  /** What a step of the guide's tour puts forward. */
  readonly guide: CityGuide
  /** The links between the units of packages a step shows, or the answer's Coral link. */
  readonly guideLinks: GuideLinkWays
  private guideWayLinks: readonly CityGuideLink[] = []

  constructor(
    private readonly layout: CityLayout,
    private readonly shapes: readonly IslandShape[],
    private readonly buildings: CityBuildings,
    private readonly flows: CityFlows,
    private readonly fading: Fading,
    pixelRatio: number,
    private readonly listeners: () => CityListeners,
    private readonly redraw: () => void,
  ) {
    this.dim = new DimFade(fading)
    this.arcs = new ArcLayer(pixelRatio)
    this.links = new SelectedLinks(
      layout,
      buildings,
      flows.imports,
      this.overlay,
      this.arcs,
      pixelRatio,
    )
    this.hoveredBuilding = new BuildingMark(HOVERED_MARK, pixelRatio)
    this.selectedBuilding = new BuildingMark(SELECTED_MARK, pixelRatio)
    this.hoveredArea = new AreaMark(HOVERED_AREA, pixelRatio)
    this.selectedArea = new AreaMark(SELECTED_AREA, pixelRatio)
    this.cycleRings = new RingSet(CYCLE_RINGS, pixelRatio)
    this.cycleWays = new CycleWayMarks(pixelRatio)
    this.folderLinks = new FolderLinkMarks(pixelRatio)
    this.ports = new OpenPort(layout, flows.ports ?? [], flows.extra, pixelRatio)
    this.portLinks = this.ports.links
    this.portBadges = this.ports.badges
    this.guide = new CityGuide(layout, shapes, buildings, pixelRatio)
    this.route = new RouteMarks(buildings, pixelRatio)
    this.answerCycle = new CycleLoop(buildings, pixelRatio)
    this.upward = new UpwardMarks(layout, buildings, pixelRatio)
    this.guideLinks = new GuideLinkWays(
      layout,
      flows,
      this.ports,
      () => this.closePort(),
      pixelRatio,
    )
    this.overlay.add(
      this.guide.group,
      this.guideLinks.group,
      this.folderLinks.group,
      this.portLinks.group,
      this.portBadges.group,
      this.cycleWays.group,
      this.cycleRings.group,
      ...this.answerCycle.groups,
      this.upward.group,
      this.hoveredArea.group,
      this.selectedArea.group,
      this.hoveredBuilding.group,
      this.selectedBuilding.group,
      this.route.group,
      this.arcs.group,
    )
    this.timing = new HoverTiming<Pointed>(
      {
        highlight: (target) => this.highlight(target),
        card: (target) => {
          this.carded = target
          this.emitHover()
        },
      },
      sameTarget,
    )
  }

  /** The pointer is now on this, at this point of the page. */
  point(target: Pointed | null, pointer: { x: number; y: number }): void {
    this.pointer = pointer
    this.timing.point(target)
    // The card follows the pointer across what it shows.
    if (this.carded && target && sameTarget(this.carded, target)) {
      this.emitHover()
    }
  }

  /** The camera moves: nothing stands out under the pointer, and no card shows. */
  clearHover(): void {
    this.timing.clear()
  }

  getSelection(): CityItem | null {
    return this.selected ? this.item(this.selected) : null
  }

  select(target: CityTarget | null): void {
    const previous = this.selected
    if (previous === target || (previous && target && sameTarget(previous, target))) {
      // Nothing changes in the city, but a click on the selection is heard: it reopens its sheet.
      if (target) {
        this.listeners().select?.(this.item(target))
      }
      return
    }
    if (previous?.kind === 'building') {
      const hovered = this.highlighted && sameTarget(this.highlighted, previous)
      this.buildings.setHighlight(previous.index, hovered ? Highlight.hovered : Highlight.none)
    }
    // The hubs of the last selection go with it, and so does the card of one under the pointer.
    if (this.highlighted?.kind === 'hub') {
      this.timing.clear()
    }
    this.selected = target
    this.guide.setSelected(target?.kind === 'building' ? target.index : null)
    this.upward.setSelected(target?.kind === 'building' ? target.index : null)
    // A selection's links take the place of the tour's while it lasts, not of an answer's.
    if (!this.answer?.upward) {
      this.guideLinks.setHidden(target !== null)
    }
    this.selectedBuilding.show(null)
    this.selectedArea.show(null, this.shapes)
    this.showLinks()
    this.showRoute()
    if (target?.kind === 'building') {
      this.buildings.setHighlight(target.index, Highlight.selected)
      this.selectedBuilding.show(this.buildings.placed[target.index] ?? null)
    } else if (target) {
      this.selectedArea.show(this.area(target), this.shapes)
    }
    // A hovered mark under the selected one would draw twice.
    this.highlight(this.highlighted)
    this.fade()
    this.listeners().select?.(target ? this.item(target) : null)
    this.redraw()
  }

  /**
   * Shows the answer to a question, or nothing: what it keeps keeps its colours and the rest fades,
   * over a selection's fading, and the selection's links make way for it.
   */
  showAnswer(answer: CityAnswer | null): void {
    if (!answer && !this.answer) {
      return
    }
    const placed =
      answer?.labelled === undefined ? undefined : this.buildings.placed[answer.labelled]
    if (answer) {
      this.answer = {
        kept: new Set(answer.kept),
        label:
          placed && answer.labelled !== undefined
            ? { building: answer.labelled, roof: roofPoint(placed) }
            : null,
        cycle: answer.cycle ?? null,
        upward: answer.upward ?? null,
      }
    } else {
      this.answer = null
    }
    this.routeFiles = answer?.route ?? null
    if (!answer) {
      this.chainFiles = null
    }
    this.answerCycle.show(this.answer?.cycle ?? null)
    this.showUpward()
    this.showWays()
    this.showLinks()
    this.showRoute()
    this.fade()
    this.highlight(this.highlighted)
  }

  /**
   * The files the answer on show labels: the file it is about, or each stop of its route. A file
   * marked in ink alone (`showChain`) is no stop: it gets no label.
   */
  answerLabels(): readonly AnswerLabel[] {
    if (this.answer?.label) {
      return [this.answer.label]
    }
    return this.routeFiles ? this.route.stops() : []
  }

  /**
   * Marks a file that depends on the one the answer labels, then its way to it, in import order:
   * the file in ink, Sun arcs from each to the next; a file alone is only marked. Nothing fades
   * again: going through the dependents one by one stays cheap.
   */
  showChain(files: readonly number[] | null): void {
    if (files === this.chainFiles) {
      return
    }
    this.chainFiles = files
    this.showRoute()
    this.highlight(this.highlighted)
  }

  /** The imports up the layers of the answer on show; the selected building keeps its mark. */
  private showUpward(): void {
    const upward = this.answer?.upward
    if (!upward) {
      this.upward.show(null, null)
      return
    }
    const { gridFiles } = this.flows.imports
    const ends = new Set<number>()
    for (const [from, to] of upward.arcs) {
      ends.add(from)
      if ('building' in to) {
        ends.add(to.building)
      } else {
        for (const file of gridFiles.get(gridKey(to.island, to.grid)) ?? []) {
          ends.add(file)
        }
      }
    }
    const selected = this.selected?.kind === 'building' ? this.selected.index : null
    this.upward.show({ arcs: upward.arcs, ends: [...ends] }, selected)
  }

  /**
   * The links between islands on show: the answer's Coral one, or the tour's in Jade, which a
   * selection's take the place of while it lasts.
   */
  private showWays(): void {
    const upward = this.answer?.upward
    if (upward) {
      this.guideLinks.show([upward.link], 'upward')
      this.guideLinks.setHidden(false)
    } else {
      this.guideLinks.show(this.guideWayLinks)
      this.guideLinks.setHidden(this.selected !== null)
    }
  }

  /** The route of the answer on show, or a dependent's way; the selected building keeps its mark. */
  private showRoute(): void {
    const selected = this.selected?.kind === 'building' ? this.selected.index : null
    if (this.routeFiles) {
      this.route.show(this.routeFiles, selected)
    } else {
      this.route.show(this.chainFiles, selected, 'incoming')
    }
  }

  /** The arcs, cycle and bridges of the selection, unless an answer is on show. */
  private showLinks(): void {
    const target = this.answer ? null : this.selected
    const cycle = target?.kind === 'building' ? this.flows.cycles.cycleOf.get(target.index) : null
    const onShow =
      cycle && target?.kind === 'building'
        ? { loop: loopThrough(cycle, target.index), members: cycle.members }
        : null
    this.links.select(target?.kind === 'building' ? target.index : null, onShow)
    this.cycleRings.show(
      onShow?.members.flatMap((member) => this.buildings.placed[member] ?? []) ?? [],
    )
    this.showCycleWays()
    this.showFolderLinks(target)
  }

  /** The island under the pointer, or the one the building or folder under it stands on. */
  hoveredIsland(): number | null {
    const pointed = this.highlighted
    if (pointed?.kind === 'island' || pointed?.kind === 'parcel') {
      return pointed.island
    }
    if (pointed?.kind === 'building') {
      return this.buildings.placed[pointed.index]?.island ?? null
    }
    return null
  }

  /**
   * Shows what a step of the guide's tour puts forward, or nothing. A selection keeps its marks
   * and its fading over the guide's.
   */
  showGuide(view: CityGuideView | null): void {
    this.guide.show(view)
    this.guideWayLinks = view?.links ?? []
    this.showWays()
    this.fade()
    // A hovered building put forward loses its ink: the guide's Jade says more.
    this.highlight(this.highlighted)
  }

  /** The hubs of the bundles on show, where a click opens them. */
  getHubs(): readonly Hub[] {
    return this.links.hubs
  }

  /** Opens a bundle into arcs of their own, its nearest files first: they grow out to them. */
  openHub(hub: Hub): void {
    if (!this.links.hubs.includes(hub)) {
      return
    }
    // The hub goes, or moves with what is left: its card and its rim go with it.
    this.timing.clear()
    this.links.open(hub)
    this.highlight(this.highlighted)
  }

  /** The ports whose badges the pointer can rest on and click. */
  getPorts(): readonly Port[] {
    return this.ports.shown
  }

  /** The counts of the guide's links on show, at the middle of their ways. */
  guideCounts(): readonly GuideLinkCount[] {
    return this.guideLinks.counts()
  }

  /** The port open, if any. */
  get openedPort(): Port | null {
    return this.ports.port
  }

  /** Opens a port, opened at this point of the page, and shows its card. */
  openPort(port: Port, pointer: { x: number; y: number } | null): void {
    if (!this.ports.canOpen(port)) {
      return
    }
    // One port at a time: the last one closes first.
    this.closePort()
    const list = this.ports.open(port, pointer)
    this.timing.clear()
    this.highlight(this.highlighted)
    this.listeners().port?.(list)
  }

  /** The open port's badge now stands here on the page, or out of the view: its card follows. */
  movePort(pointer: { x: number; y: number } | null): void {
    const list = this.ports.move(pointer)
    if (list) {
      this.listeners().port?.(list)
    }
  }

  /** One of the open port's links stands out, the others faded; or none does. */
  focusPortLink(index: number | null): void {
    if (this.ports.focus(index)) {
      this.redraw()
    }
  }

  closePort(): void {
    if (!this.ports.close()) {
      return
    }
    this.highlight(this.highlighted)
    this.listeners().port?.(null)
  }

  /** Moves the fading on; true while it still has a way to go. */
  update(now: number): boolean {
    return this.dim.update(now)
  }

  /** Lets go of the marks; a card still shown is withdrawn, and so is an open port's. */
  dispose(): void {
    this.timing.clear()
    this.closePort()
    this.guide.dispose()
    this.guideLinks.dispose()
    this.hoveredBuilding.dispose()
    this.selectedBuilding.dispose()
    this.hoveredArea.dispose()
    this.selectedArea.dispose()
    this.cycleRings.dispose()
    this.cycleWays.dispose()
    this.folderLinks.dispose()
    this.ports.dispose()
    this.links.dispose()
    this.route.dispose()
    this.answerCycle.dispose()
    this.upward.dispose()
    this.arcs.dispose()
  }

  /**
   * The ways the loop of the cycle on show takes between islands, outlined in red: the answer's,
   * or the selected file's.
   */
  private showCycleWays(): void {
    const loop = this.answer?.cycle?.loop ?? this.links.cycle?.loop
    if (!loop) {
      this.cycleWays.show(null)
      return
    }
    const pairs = loopIslandPairs(loop, (building) => this.buildings.placed[building]?.island)
    const { bridges, ferries, unshown = [], extra } = this.flows
    this.cycleWays.show(cycleWays(pairs, bridges, ferries, unshown, extra))
  }

  /** A selected folder's bridges and ferry lines stand out; none for a file. */
  private showFolderLinks(target: CityTarget | null): void {
    if (!target || target.kind === 'building') {
      this.folderLinks.show(null)
      return
    }
    const rect =
      target.kind === 'parcel'
        ? this.layout.islands[target.island]?.parcels[target.parcel]?.rect
        : undefined
    const flows = folderFlows(this.layout, { island: target.island, ...(rect ? { rect } : {}) })
    // An island shows all its links: those left undrawn sail out too.
    const { extra, unshown = [] } = this.flows
    const extras =
      target.kind === 'island' && extra
        ? islandExtras(target.island, unshown, extra, this.ports.ports)
        : []
    this.folderLinks.show(
      folderWays(target.island, flows, this.flows.bridges, [...this.flows.ferries, ...extras]),
    )
  }

  private highlight(pointed: Pointed | null): void {
    const previous = this.highlighted
    if (previous?.kind === 'building') {
      const selected = this.selected && sameTarget(this.selected, previous)
      this.buildings.setHighlight(previous.index, selected ? Highlight.selected : Highlight.none)
    }
    this.highlighted = pointed
    this.guide.setHovered(this.hoveredIsland())
    // A hovered hub rims its count, a port its badge (the open one keeps it rimmed); nothing of
    // the city stands out meanwhile.
    this.arcs.hoverLabel(pointed?.kind === 'hub' ? this.links.hubs.indexOf(pointed.hub) : null)
    const ports = this.getPorts()
    const rimmed = pointed?.kind === 'port' ? pointed.port : this.ports.port
    this.portBadges.hoverLabel(rimmed ? ports.indexOf(rimmed) : null)
    const target = pointed?.kind === 'hub' || pointed?.kind === 'port' ? null : pointed
    const selected = target && this.selected && sameTarget(target, this.selected)
    const building = target?.kind === 'building' && !selected ? target : null
    // A linked building keeps its Marine or Sun mark, one put forward its Jade, one on a route its
    // own: they say more.
    const inked =
      building &&
      !this.links.isMarked(building.index) &&
      !this.guide.has(building.index) &&
      !this.route.has(building.index) &&
      !this.upward.has(building.index)
        ? building
        : null
    this.hoveredBuilding.show(inked ? (this.buildings.placed[inked.index] ?? null) : null)
    if (building) {
      this.buildings.setHighlight(building.index, Highlight.hovered)
    }
    const area = target && target.kind !== 'building' && !selected ? this.area(target) : null
    this.hoveredArea.show(area, this.shapes)
    this.redraw()
  }

  private emitHover(): void {
    const pointed = this.carded
    if (pointed?.kind === 'hub') {
      const { bundle } = pointed.hub
      const island: CityTarget = { kind: 'island', island: bundle.island }
      this.listeners().hover?.({
        ...this.item(island),
        pointer: this.pointer,
        bundle: {
          direction: bundle.direction,
          files: bundle.ends.length,
          more: (bundle.shown ?? 0) > 0,
          opens: Math.min(bundle.ends.length, OPENED_ARCS),
        },
      })
      return
    }
    if (pointed?.kind === 'port') {
      const { port } = pointed
      this.listeners().hover?.({
        ...this.item({ kind: 'island', island: port.island }),
        pointer: this.pointer,
        port: { links: this.ports.gathered(port).length },
      })
      return
    }
    this.listeners().hover?.(pointed ? { ...this.item(pointed), pointer: this.pointer } : null)
  }

  /** Fades what an answer leaves out, or else the selection, or else the guide, or nothing. */
  private fade(): void {
    const answer = this.answer
    const kept: KeptAreas | null = answer
      ? { kept: (index) => answer.kept.has(index), trees: [1, 1, 0, 0] }
      : this.selected
        ? this.keep(this.selected)
        : this.guide.kept()
    if (!kept) {
      this.dim.toward(0)
      return
    }
    this.buildings.setKept(kept.kept)
    this.fading.keptArea.value.set(...kept.trees)
    this.dim.toward(1)
  }

  /** The buildings and the trees that keep their colours around a selection. */
  private keep(target: CityTarget): KeptAreas | null {
    if (target.kind === 'building') {
      const linked = this.links.linked()
      for (const member of this.links.cycle?.members ?? []) {
        linked.add(member)
      }
      return { kept: (index) => index === target.index || linked.has(index), trees: [1, 1, 0, 0] }
    }
    const area = this.area(target)
    return area ? keptInAreas(this.layout, this.buildings.placed, this.shapes, [area]) : null
  }

  private area(target: CityTarget): Area | null {
    return areaOf(this.layout, target)
  }

  /** The cycle a building is part of, if any. */
  cycleOf(building: number): Cycle | undefined {
    return this.flows.cycles.cycleOf.get(building)
  }

  private item(target: CityTarget): CityItem {
    return { target, path: targetPath(this.layout, this.buildings, target) }
  }
}

function targetPath(layout: CityLayout, buildings: CityBuildings, target: CityTarget) {
  switch (target.kind) {
    case 'building':
      return buildings.placed[target.index]?.file.path ?? ''
    case 'island':
      return layout.islands[target.island]?.path ?? ''
    case 'parcel':
      return layout.islands[target.island]?.parcels[target.parcel]?.path ?? ''
  }
}
