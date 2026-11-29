import {
  Color,
  type Group,
  PCFShadowMap,
  Scene,
  Timer,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three'
import type { PlacedBuilding } from '../buildings/placed-buildings'
import { BOAT_LENGTH, type DecorStats } from '../decor/decor-mesh'
import type { Fleet } from '../decor/fleet'
import type { LinkEnd } from '../flows/selection-links'
import { cityGuideView, type GuidePaths } from '../interaction/city-guide'
import type { AnswerLabel, CityInteraction } from '../interaction/city-interaction'
import type { AreaLabelText, CameraView, CityItem, CityListeners } from '../interaction/city-items'
import type { CityPicker, CityTarget } from '../interaction/picking'
import type { CityTargets } from '../interaction/targets'
import { DASH_PERIOD } from '../render/arc-mesh'
import { disposeObject } from '../render/dispose-object'
import { OPEN_SEA, seaSize } from '../terrain/sea'
import type { CityLayout } from '../world/layout'
import { boardToThree } from '../world/units'
import { AreaLabels, type CanvasSize } from './area-labels'
import { CameraRig } from './camera-rig'
import { CityPointer } from './city-pointer'
import { buildCity } from './city-scene'
import { CitySun, SHADOW_MARGIN } from './city-sun'
import { type Drive, STILL } from './drive'
import { extentOf, flightRadius, unionSphere } from './flight'
import { FrameCounter, type FrameStats, type LinkStats, NO_LINKS } from './frame-stats'
import { GuideLabels } from './guide-labels'
import { LABEL_FONTS, LabelPills } from './label-pills'
import { UnitLabels } from './unit-labels'
import { encodePng, picturePixels, VIEW_IMAGE } from './view-image'

/**
 * Boats and arcs move at 30 frames a second at most: every other frame at 60 Hz, a little under
 * 1/30 s so that a frame a hair early does not wait for the next.
 */
const ANIMATION_FRAME = 1000 / 30 - 4
/** Boats sail only while one at the camera's target spans this many device pixels or more. */
const SAIL_PIXELS = 3
/**
 * The arcs' dashes move only while a period at the camera's target spans this many device pixels
 * or more: shorter, they have filled in (`SOLID_BELOW` of the arcs).
 */
const DASH_PIXELS = 6

export interface CityEngineOptions {
  /** Draw every frame, even when nothing moves: to measure the frame rate. */
  continuous?: boolean
}

/**
 * Where the camera looks from: the point it aims at on the board and its distance, in u; its
 * heading and its tilt from the vertical, in degrees.
 */
export interface CameraPose {
  x: number
  y: number
  distance: number
  azimuth: number
  polar: number
}

/** The 3D city: owns its canvas, its WebGL context and everything it draws. */
export class CityEngine {
  private readonly renderer: WebGLRenderer
  private readonly scene = new Scene()
  private readonly rig: CameraRig
  private readonly sun: CitySun
  private readonly timer = new Timer()
  private readonly continuous: boolean
  private city: Group | null = null
  // Files per square unit of the plateaux, for the scale.
  private density = 0
  private targets: CityTargets | null = null
  private layout: CityLayout | null = null
  private placed: readonly PlacedBuilding[] = []
  private view: CameraView | null = null
  private needsRender = true
  private decor: DecorStats = { instances: 0, triangles: 0 }
  private links: LinkStats = NO_LINKS
  private readonly counter = new FrameCounter()
  private picker: CityPicker | null = null
  private fleet: Fleet | null = null
  // Boats and arcs move together, on one clock: never more than 30 frames a second between them.
  private animatedAt = Number.NEGATIVE_INFINITY
  private readonly lessMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  private interaction: CityInteraction | null = null
  private listeners: CityListeners = {}
  private cameraMoving = false
  private drive: Drive = STILL
  private readonly pointer: CityPointer
  private readonly guideLabels: GuideLabels
  private readonly areaLabels: AreaLabels
  private readonly labelPills: LabelPills
  private readonly unitLabels: UnitLabels

  constructor(container: HTMLElement, { continuous = false }: CityEngineOptions = {}) {
    this.continuous = continuous
    this.renderer = new WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      // The outline of a marked building is cut out with the stencil.
      stencil: true,
    })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = PCFShadowMap
    // The sun is fixed and the city does not move: the shadow map is drawn once per city
    // (load), not on every frame the camera moves.
    this.renderer.shadowMap.autoUpdate = false
    container.append(this.renderer.domElement)

    this.scene.background = new Color(OPEN_SEA)
    this.rig = new CameraRig(this.renderer, this.lessMotion, () => {
      this.needsRender = true
    })

    this.sun = new CitySun(this.renderer, this.scene)

    this.pointer = new CityPointer(this.renderer.domElement, this.rig.camera, {
      interaction: () => this.interaction,
      picker: () => this.picker,
      cameraMoving: () => this.cameraMoving,
      takeCamera: () => this.takeCamera(),
      select: (target) => this.select(target),
      fly: (target) => this.fly(target),
      labelAt: (x, y) => this.unitLabels.at(x, y) ?? this.areaLabels.at(x, y),
      pickTook: (ms) => {
        this.counter.stats.pickMs = ms
      },
    })
    this.guideLabels = new GuideLabels(this.renderer.domElement, this.rig.camera)
    this.areaLabels = new AreaLabels(this.renderer.domElement, this.rig.camera)
    this.unitLabels = new UnitLabels(this.renderer.domElement, this.rig.camera)
    this.labelPills = new LabelPills(() => this.renderer.getPixelRatio())
    this.scene.add(this.labelPills.group)
    // Labels are measured and drawn in their fonts: again once those have loaded.
    if (document.fonts) {
      Promise.all(LABEL_FONTS.map((font) => document.fonts.load(font))).then(
        () => {
          this.areaLabels.remeasure()
          this.unitLabels.remeasure()
          this.labelPills.redraw()
          this.needsRender = true
        },
        () => {},
      )
    }
    this.setSize(container.clientWidth, container.clientHeight)
    this.renderer.setAnimationLoop((time) => this.frame(time))
  }

  /** Who hears of hover cards and selections. */
  setListeners(listeners: CityListeners): void {
    this.listeners = listeners
    // The new listeners hear of the view at the next frame drawn.
    this.view = null
    this.needsRender = true
  }

  /** Moves the camera as the keys held down say, until told otherwise. */
  setDrive(drive: Drive): void {
    if (drive.right !== 0 || drive.forward !== 0 || drive.turn !== 0) {
      this.takeCamera()
    }
    this.drive = drive
  }

  /** The user takes the camera: it stops going round, and the listeners hear of it. */
  private takeCamera(): void {
    this.rig.stopOrbit()
    this.listeners.gesture?.()
  }

  /**
   * Selects a building or a folder, or nothing. The camera stays, unless a panel hides the
   * selection: it then slides just clear of it.
   */
  select(target: CityTarget | null): void {
    // Clearing a selection there is not leaves the camera alone: a tour's flight goes on.
    if (target !== null || this.interaction?.getSelection()) {
      this.rig.stopOrbit()
    }
    this.interaction?.select(target)
    this.revealSelection()
  }

  /**
   * Pixels a panel covers on the right of the canvas, 0 for none: flights frame left of them, and
   * a selection they come to hide slides clear.
   */
  setViewInset(right: number): void {
    if (this.rig.setInset(right)) {
      this.revealSelection()
    }
  }

  /** Pixels a panel covers on the left of the canvas, 0 for none: flights frame right of it. */
  setLeftInset(left: number): void {
    this.rig.setLeftInset(left)
  }

  /**
   * Frames these files and folders together, each with the room a flight to it gives, or the
   * whole city when none is found; selects nothing.
   */
  frameAll(paths: readonly string[]): void {
    if (!this.layout || !this.targets) {
      return
    }
    const sphere = this.sphereOf(paths)
    if (sphere) {
      this.rig.frameSphere(sphere.centre, sphere.radius)
    } else {
      this.rig.frameWhole()
    }
  }

  /**
   * Flies as the tour does to these files and folders together, or to the whole city when none
   * is found: slowly, softly, at the tour's tilt.
   */
  frameTour(paths: readonly string[]): void {
    if (!this.layout || !this.targets) {
      return
    }
    const sphere = this.sphereOf(paths)
    if (sphere) {
      this.rig.glideToSphere(sphere.centre, sphere.radius)
    } else {
      this.rig.glideToWhole()
    }
  }

  /** The sphere around these files and folders, each with the room a flight to it gives. */
  private sphereOf(paths: readonly string[]): ReturnType<typeof unionSphere> {
    const { layout, targets } = this
    if (!layout || !targets) {
      return null
    }
    const extents = paths.flatMap((path) => {
      const target = targets.at(path)
      return (target && extentOf(target, layout, this.placed)) || []
    })
    return unionSphere(extents)
  }

  /** Selects the building of a file or the island or parcel of a folder, and flies to it. */
  flyTo(path: string): boolean {
    const target = this.targets?.at(path) ?? null
    if (target) {
      this.interaction?.select(target)
      this.fly(target)
    }
    return target !== null
  }

  clearSelection(): void {
    this.select(null)
  }

  getSelection(): CityItem | null {
    return this.interaction?.getSelection() ?? null
  }

  /**
   * Shows what a step of the guide's tour puts forward, or nothing; the camera stays. Its labels
   * are heard of by `guideLabels` as they move.
   */
  showGuide(paths: GuidePaths | null): void {
    const { interaction, layout, targets } = this
    if (!interaction || !layout || !targets) {
      return
    }
    const view =
      paths && cityGuideView(paths, layout, targets, (building) => interaction.cycleOf(building))
    interaction.showGuide(view)
    this.unitLabels.setUnits(view?.units ?? [])
    this.needsRender = true
  }

  /**
   * Shows the answer to a question of the guide, by path: what it keeps keeps its colours and the
   * rest fades; the file it is about, or each stop of its route, gets a label, heard of by
   * `guideLabels`; a cycle gets its rings, its loop and its badge; a pair of islands whose imports
   * go up the layers, by their folders, gets its link in Coral and an arc for each import, from a
   * file to a file or a package's folder. Null shows nothing; the camera stays.
   */
  showAnswer(
    answer: {
      kept: readonly string[]
      labelled?: string
      route?: readonly string[]
      cycle?: { members: readonly string[]; loop: readonly string[] }
      upward?: { from: string; to: string; arcs: readonly (readonly [string, string])[] }
    } | null,
  ): void {
    const { interaction, targets, layout } = this
    if (!interaction || !targets || !layout) {
      return
    }
    const building = (path: string) => {
      const target = targets.at(path)
      return target?.kind === 'building' ? target.index : null
    }
    const buildings = (paths: readonly string[]) => paths.flatMap((path) => building(path) ?? [])
    const labelled = answer?.labelled === undefined ? null : building(answer.labelled)
    // A route is drawn whole or not at all: a stop without a building would shift its ends,
    // its arcs and its numbers.
    const route = answer?.route && buildings(answer.route)
    const whole = route && route.length === answer?.route?.length ? route : null
    // So is a cycle's loop; its rings go round the members the city shows.
    const loop = answer?.cycle && buildings(answer.cycle.loop)
    const cycle =
      answer?.cycle && loop && loop.length === answer.cycle.loop.length
        ? { members: buildings(answer.cycle.members), loop }
        : null
    const upward = answer?.upward && this.upwardOf(answer.upward, layout, targets)
    interaction.showAnswer(
      answer && {
        kept: buildings(answer.kept),
        ...(labelled === null ? {} : { labelled }),
        ...(whole ? { route: whole } : {}),
        ...(cycle ? { cycle } : {}),
        ...(upward ? { upward } : {}),
      },
    )
    this.needsRender = true
  }

  /**
   * A pair of islands and its imports up the layers, by path, as the city holds them: an import
   * whose ends the city does not show is left out; none for islands it does not have.
   */
  private upwardOf(
    upward: { from: string; to: string; arcs: readonly (readonly [string, string])[] },
    layout: CityLayout,
    targets: CityTargets,
  ): { link: { from: number[]; to: number }; arcs: [number, LinkEnd][] } | null {
    const from = targets.at(upward.from)
    const to = targets.at(upward.to)
    if (from?.kind !== 'island' || to?.kind !== 'island') {
      return null
    }
    // A package's grid, by its folder's path
    const grids = new Map<string, LinkEnd>()
    layout.islands.forEach((island, at) => {
      island.grids?.forEach((grid, gridAt) => {
        if (grid.path !== undefined) {
          grids.set(grid.path, { island: at, grid: gridAt })
        }
      })
    })
    const arcs = upward.arcs.flatMap(([source, target]): [number, LinkEnd][] => {
      const start = targets.at(source)
      const end = targets.at(target)
      const landing = end?.kind === 'building' ? { building: end.index } : grids.get(target)
      return start?.kind === 'building' && landing ? [[start.index, landing]] : []
    })
    return { link: { from: [from.island], to: to.island }, arcs }
  }

  /**
   * Marks a file that depends on the one an answer labels, then its way to it, by path, in import
   * order: the file in ink, Sun arcs along the way. Drawn whole or not at all; null marks none.
   */
  showChain(paths: readonly string[] | null): void {
    const { interaction, targets } = this
    if (!interaction || !targets) {
      return
    }
    const files = paths?.flatMap((path) => {
      const target = targets.at(path)
      return target?.kind === 'building' ? [target.index] : []
    })
    interaction.showChain(files && files.length === paths?.length ? files : null)
    this.needsRender = true
  }

  /** What the labels of islands and folders say, by path; a folder not in it gets none. */
  setAreaLabels(texts: ReadonlyMap<string, AreaLabelText>): void {
    this.areaLabels.setTexts(texts)
    this.needsRender = true
  }

  /** Selects the building of a file or the island or parcel of a folder; false for none. */
  selectPath(path: string): boolean {
    const target = this.targets?.at(path) ?? null
    if (target) {
      this.select(target)
    }
    return target !== null
  }

  /** Comes closer (1) or pulls back (-1) by a button's step, around the same target. */
  zoom(direction: 1 | -1): void {
    this.takeCamera()
    this.rig.zoom(direction)
  }

  /** Frames the whole city again, at the same heading and tilt. */
  recenter(): void {
    this.takeCamera()
    this.rig.recenter()
  }

  /** Looks straight down, or back at the tilt it left. */
  toggleTopView(): void {
    this.takeCamera()
    this.rig.toggleTopView()
  }

  /** Turns to face north, the shorter way. */
  faceNorth(): void {
    this.takeCamera()
    this.rig.faceNorth()
  }

  /** Flies to a file's building and its block, or to a folder whole, at the same heading and tilt. */
  private fly(target: CityTarget): void {
    const extent = this.layout && extentOf(target, this.layout, this.placed)
    if (extent) {
      this.rig.frameSphere(extent.centre, flightRadius(extent))
    }
  }

  /** Slides the camera sideways just enough for the selection to clear the panel that hides it. */
  private revealSelection(): void {
    const target = this.interaction?.getSelection()?.target
    this.rig.reveal((target && this.layout && extentOf(target, this.layout, this.placed)) || null)
  }

  /** One of the open port's links stands out, or none does. */
  focusPortLink(index: number | null): void {
    this.interaction?.focusPortLink(index)
  }

  closePort(): void {
    this.interaction?.closePort()
  }

  /** Opens the port of an island, if it has one, its card beside its badge. */
  openPortOf(island: number): void {
    const interaction = this.interaction
    const port = interaction?.getPorts().find((each) => each.island === island)
    if (!interaction || !port) {
      return
    }
    // The camera may have been moved since the last frame: it is where it goes.
    this.rig.settle()
    interaction.openPort(port, this.pointer.badgeOnPage(port))
  }

  /** Replaces the city on show and frames it. */
  load(layout: CityLayout): void {
    this.rig.stopOrbit()
    if (this.city) {
      this.scene.remove(this.city)
      disposeObject(this.city)
    }
    this.dropInteraction()
    const city = buildCity(
      layout,
      this.renderer.getPixelRatio(),
      () => this.listeners,
      () => {
        this.needsRender = true
      },
    )
    this.decor = city.decor
    this.links = city.links
    this.fleet = city.fleet
    this.animatedAt = Number.NEGATIVE_INFINITY
    this.picker = city.picker
    this.targets = city.targets
    this.layout = layout
    this.areaLabels.setLayout(layout)
    this.unitLabels.setLayout(layout)
    this.placed = city.placed
    this.density = city.density
    this.view = null
    this.interaction = city.interaction
    this.scene.add(city.interaction.overlay)
    this.city = city.group
    this.scene.add(this.city)

    const { bounds } = layout
    const [cx, , cz] = boardToThree(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, 0)
    const centre = new Vector3(cx, 0, cz)
    const radius = Math.hypot(bounds.width, bounds.height) / 2
    this.sun.fit(centre, radius + SHADOW_MARGIN)

    this.rig.frameCity(centre, radius, bounds, city.top, seaSize(layout))
    this.renderer.shadowMap.needsUpdate = true
    this.needsRender = true
  }

  /** Points the camera at a board point from `distance` u away; angles in degrees if given. */
  lookAt(x: number, y: number, distance: number, azimuth?: number, polar?: number): void {
    const [tx, , tz] = boardToThree(x, y, 0)
    const radians = (degrees: number | undefined) =>
      degrees === undefined ? undefined : (degrees * Math.PI) / 180
    this.rig.lookAt(tx, tz, distance, radians(azimuth), radians(polar))
  }

  /** Where the camera looks from, as `lookAt` takes it: a board point, u and degrees. */
  getPose(): CameraPose {
    const { x, z, distance, azimuth, polar } = this.rig.pose()
    const degrees = (radians: number) => (radians * 180) / Math.PI
    // `boardToThree(x, y)` is `[x, 0, -y]`.
    return { x, y: -z || 0, distance, azimuth: degrees(azimuth), polar: degrees(polar) }
  }

  setSize(width: number, height: number): void {
    if (width === 0 || height === 0) {
      return
    }
    this.renderer.setSize(width, height)
    this.rig.resize(width, height)
    this.needsRender = true
  }

  /**
   * A PNG of the view, `VIEW_IMAGE` in size, without the interface: what the canvas draws, from
   * the same pose with the same vertical field, at the picture's proportions. Its labels are
   * placed as on a canvas of half its size in CSS pixels (1200 by 750) at density 2.
   */
  captureImage(): Promise<Blob> {
    try {
      return encodePng(this.drawPicture(), VIEW_IMAGE.width, VIEW_IMAGE.height)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  /**
   * Draws the picture on the canvas itself, at its size and density, reads it back and draws the
   * screen's frame again, all in one task: the page is never shown the picture, and every
   * shader that measures pixels against the drawing buffer measures them against the picture.
   */
  private drawPicture(): Uint8ClampedArray<ArrayBuffer> {
    const { renderer } = this
    const { camera } = this.rig
    const gl = renderer.getContext()
    if (gl.isContextLost()) {
      throw new Error('the WebGL context is lost')
    }
    const screen = renderer.getSize(new Vector2())
    const ratio = renderer.getPixelRatio()
    const aspect = camera.aspect
    const { width, height } = VIEW_IMAGE
    const picture = { width: width / VIEW_IMAGE.ratio, height: height / VIEW_IMAGE.ratio }
    try {
      // The canvas keeps its size on the page: only its drawing buffer changes, in one go
      // (`setPixelRatio` would first resize it to the screen's size at the picture's density).
      renderer.setDrawingBufferSize(picture.width, picture.height, VIEW_IMAGE.ratio)
      if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) {
        throw new Error(
          `the drawing buffer is ${gl.drawingBufferWidth} by ${gl.drawingBufferHeight}`,
        )
      }
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      this.drawStill(picture)
      const rows = new Uint8Array(width * height * 4)
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, rows)
      // Lost while drawing, the context reads back black.
      if (gl.isContextLost()) {
        throw new Error('the WebGL context was lost while drawing the picture')
      }
      return picturePixels(rows, width, height)
    } finally {
      renderer.setDrawingBufferSize(screen.x, screen.y, ratio)
      camera.aspect = aspect
      camera.updateProjectionMatrix()
      // Its labels back at once: those the picture left out must not fade in again.
      this.drawStill(null)
      // The next frame does all a frame does (the guide's labels, the listeners), whatever was
      // asked of it before.
      this.needsRender = true
    }
  }

  /** Draws a frame now: the picture's, at this size in CSS pixels, or the screen's for null. */
  private drawStill(picture: CanvasSize | null): void {
    this.rig.fitNear()
    this.placeAreaLabels(picture ?? undefined, true)
    this.renderer.render(this.scene, this.rig.camera)
  }

  getStats(): FrameStats {
    return this.counter.stats
  }

  /** How the city on show draws the imports between islands, as soon as it is loaded. */
  getLinkStats(): LinkStats {
    return this.links
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null)
    this.pointer.dispose()
    this.dropInteraction()
    this.rig.dispose()
    if (this.city) {
      disposeObject(this.city)
      this.city = null
    }
    this.scene.remove(this.labelPills.group)
    this.labelPills.dispose()
    this.sun.dispose()
    this.timer.dispose()
    if (import.meta.env.DEV) {
      const { geometries, textures } = this.renderer.info.memory
      if (geometries > 0 || textures > 0) {
        console.warn(`CityEngine leaked ${geometries} geometries and ${textures} textures`)
      }
    }
    this.renderer.dispose()
    // Browsers cap live WebGL contexts: give this one back now rather than at collection.
    this.renderer.forceContextLoss()
    this.renderer.domElement.remove()
  }

  /** Forgets the hover and the selection of the city on show, and says so. */
  private dropInteraction(): void {
    const interaction = this.interaction
    if (interaction) {
      const selected = interaction.getSelection() !== null
      this.scene.remove(interaction.overlay)
      interaction.dispose()
      this.interaction = null
      if (selected) {
        this.listeners.select?.(null)
      }
    }
    this.picker = null
    this.fleet = null
    this.targets = null
    this.areaLabels.setLayout(null)
    this.unitLabels.setLayout(null)
    this.labelPills.clear()
    this.tellGuideLabels()
  }

  /**
   * Whether the boats sail: not when the system asks for less motion, nor when they are too small
   * to see (a hidden tab gets no frames at all).
   */
  private boatsSail(): boolean {
    return !this.lessMotion.matches && BOAT_LENGTH * this.rig.pixelsPerUnit() >= SAIL_PIXELS
  }

  /** Tells the listeners where the camera looks from, when that changes. */
  private tellView(): void {
    if (!this.city) {
      return
    }
    const view = this.rig.view(this.density)
    const last = this.view
    if (
      !last ||
      last.bearing !== view.bearing ||
      last.topView !== view.topView ||
      last.scaleFiles !== view.scaleFiles
    ) {
      this.view = view
      this.listeners.view?.(view)
    }
  }

  /** Tells the listeners where the guide's labels stand, when that changes. */
  private tellGuideLabels(): void {
    const labelled: AnswerLabel[] = [
      ...(this.interaction?.guide.labels() ?? []),
      ...(this.interaction?.answerLabels() ?? []),
    ]
    const roofs = labelled.map(({ building, roof, free }) => ({
      path: this.placed[building]?.file.path ?? '',
      roof,
      free: free ?? false,
    }))
    const labels = this.guideLabels.place(roofs)
    if (labels) {
      this.listeners.guideLabels?.(labels)
    }
  }

  /**
   * Places the labels of islands and folders for the frame about to be drawn: between pixels
   * while the camera glides, on whole pixels once it rests. True while they still come or go.
   * Those of a `still` picture of this size, on whole pixels; at once if `instant`.
   */
  private placeAreaLabels(still?: CanvasSize, instant = false): boolean {
    const now = performance.now()
    this.rig.camera.updateMatrixWorld()
    const selected = this.interaction?.getSelection()?.target ?? null
    // While the guide labels units, an island keeps its own label only under the pointer,
    // selected, or holding a unit's parcel.
    const units = this.unitLabels.place(
      this.interaction?.guideCounts(),
      this.interaction?.guide.litUnit ?? null,
      still,
    )
    const hovered = this.interaction?.hoveredIsland() ?? null
    this.areaLabels.setQuiet(
      this.unitLabels.active
        ? (target) =>
            target.kind === 'island' &&
            (target.island === hovered ||
              (selected?.kind !== 'building' && selected?.island === target.island) ||
              this.unitLabels.hosts(target.island))
        : null,
    )
    const labels = [...this.areaLabels.place(selected, now, still), ...units]
    const fading = this.labelPills.show(labels, now, {
      snap: still !== undefined || !this.cameraMoving,
      instant: instant || this.lessMotion.matches,
    })
    return fading || this.areaLabels.pending
  }

  private frame(time: number): void {
    this.timer.update(time)
    const delta = this.timer.getDelta()
    const moved = this.rig.step(delta, this.drive, this.picker)
    if (moved !== this.cameraMoving) {
      this.cameraMoving = moved
      // No card while the camera moves; once it rests, what lies under the pointer may differ.
      if (moved) {
        this.interaction?.clearHover()
      } else {
        this.pointer.hover()
        // At rest, the labels come down on whole pixels.
        this.needsRender = true
      }
    }
    if (this.interaction?.update(time)) {
      this.needsRender = true
    }
    const tick = time - this.animatedAt >= ANIMATION_FRAME
    let animated = false
    const arcs = this.interaction?.arcs
    if (arcs?.grows) {
      arcs.grow(time, this.lessMotion.matches)
      this.needsRender = true
    }
    if (arcs?.moves) {
      // Still when the system asks for less motion: drawn once, their way shown by two spots.
      const still = this.lessMotion.matches
      const seen = DASH_PERIOD * this.rig.pixelsPerUnit() >= DASH_PIXELS
      if (still !== arcs.still || (!still && seen && tick)) {
        arcs.update(time / 1000, still)
        animated = true
      }
    }
    if (this.fleet?.sails && tick && this.boatsSail()) {
      this.fleet.update(time / 1000)
      animated = true
    }
    if (animated) {
      this.animatedAt = time
      this.needsRender = true
    }
    if (moved || this.needsRender || this.continuous) {
      this.rig.fitNear()
      const labelsMove = this.placeAreaLabels()
      this.renderer.render(this.scene, this.rig.camera)
      // Labels coming, going or waiting to need frames, even with nothing else moving.
      this.needsRender = labelsMove
      // The view changes only with a frame drawn: the camera moved, or the window's size.
      this.tellView()
      this.tellGuideLabels()
      // An open port's card keeps beside its badge.
      const port = this.interaction?.openedPort
      if (port) {
        this.interaction?.movePort(this.pointer.badgeOnPage(port))
      }
      this.counter.drawn(this.renderer.info, this.decor, this.links)
    }
    this.counter.tick(time)
  }
}
