import {
  AlwaysStencilFunc,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  type IUniform,
  KeepStencilOp,
  Matrix4,
  Mesh,
  NotEqualStencilFunc,
  ReplaceStencilOp,
  ShaderMaterial,
  Vector2,
  Vector3,
} from 'three'
import { buildingGeometry } from '../buildings/archetype-geometry'
import type { PlacedBuilding } from '../buildings/placed-buildings'
import { type MarkStyle, OUTLINE_ORDER, OUTLINE_SHIFTS } from './building-marks'
import { flatFragment, INK } from './ink'
import { RingSet } from './rings'

// The marks of many buildings in one style, without pins, in a few draws whatever their number:
// the outline goes around all their silhouettes at once, and their rings and discs are drawn as
// instances. Hundreds of marked buildings would otherwise take five draws each.

// The silhouettes are already in place in the scene: only the shift is left to do.
const outlineVertex = /* glsl */ `
uniform vec2 resolution;
uniform float width;
attribute vec2 shift;
void main() {
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  clip.xy += shift * width * 2.0 / resolution * clip.w;
  gl_Position = clip;
}
`

export class BuildingMarkSet {
  readonly group = new Group()
  private readonly resolution: IUniform<Vector2> = { value: new Vector2(1, 1) }
  private readonly discs: RingSet | null
  private readonly rings: RingSet
  private readonly outerRings: RingSet | null
  private marked = 0

  constructor(
    private readonly style: MarkStyle,
    private readonly pixelRatio: number,
  ) {
    const colour = style.colour ?? INK
    const { disc, outerRing } = style
    this.discs = disc
      ? new RingSet(
          { ring: 0, ringMinimum: 0, colour: disc.colour, outset: disc.outset },
          pixelRatio,
          true,
        )
      : null
    this.rings = new RingSet(
      { ring: style.ring, ringMinimum: style.ringMinimum, colour, outset: 0 },
      pixelRatio,
    )
    this.outerRings = outerRing ? new RingSet({ ...outerRing, colour }, pixelRatio) : null
    for (const set of [this.discs, this.rings, this.outerRings]) {
      if (set) {
        this.group.add(set.group)
      }
    }
  }

  /** How many buildings it marks. */
  get size(): number {
    return this.marked
  }

  /** Marks these buildings, or none. */
  show(placed: readonly PlacedBuilding[]): void {
    this.clearOutline()
    this.marked = placed.length
    for (const set of [this.discs, this.rings, this.outerRings]) {
      set?.show(placed)
    }
    if (placed.length > 0) {
      this.group.add(...this.outline(placed))
    }
  }

  dispose(): void {
    this.clearOutline()
    this.marked = 0
    for (const set of [this.discs, this.rings, this.outerRings]) {
      set?.dispose()
    }
  }

  private clearOutline(): void {
    for (const child of [...this.group.children]) {
      if (child instanceof Mesh) {
        this.group.remove(child)
        child.geometry.dispose()
        ;(child.material as ShaderMaterial).dispose()
      }
    }
  }

  /** Every silhouette in the stencil, then the band of colour around them all. */
  private outline(placed: readonly PlacedBuilding[]): Mesh[] {
    const positions: number[] = []
    const turn = new Matrix4()
    const point = new Vector3()
    for (const { building, position, angle } of placed) {
      turn.makeRotationY(angle).setPosition(...position)
      for (const triangle of buildingGeometry(building)) {
        for (const vertex of triangle) {
          const [x, y, z] = vertex.position
          const [sx, sy, sz] = vertex.sideFactor
          const [h, s] = vertex.heightFactor
          point
            .set(
              x + sx * building.side,
              y + sy * building.side + h * building.height + s * building.split,
              z + sz * building.side,
            )
            .applyMatrix4(turn)
          positions.push(point.x, point.y, point.z)
        }
      }
    }
    const geometry = new InstancedBufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
    // The first copy stays in place: it is the silhouette.
    const shifts = [0, 0]
    for (let at = 0; at < OUTLINE_SHIFTS; at++) {
      const angle = (at / OUTLINE_SHIFTS) * 2 * Math.PI
      shifts.push(Math.cos(angle), Math.sin(angle))
    }
    geometry.setAttribute('shift', new InstancedBufferAttribute(new Float32Array(shifts), 2))
    const common = {
      uniforms: {
        resolution: this.resolution,
        width: { value: this.style.outline * this.pixelRatio },
        colour: { value: new Vector3(...(this.style.colour ?? INK)) },
      },
      vertexShader: outlineVertex,
      fragmentShader: flatFragment,
      side: DoubleSide,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      stencilWrite: true,
      stencilRef: 1,
    }
    const mask = new Mesh(
      geometry.clone(),
      new ShaderMaterial({
        ...common,
        colorWrite: false,
        stencilFunc: AlwaysStencilFunc,
        stencilZPass: ReplaceStencilOp,
      }),
    )
    ;(mask.geometry as InstancedBufferGeometry).instanceCount = 1
    geometry.instanceCount = OUTLINE_SHIFTS + 1
    const band = new Mesh(
      geometry,
      new ShaderMaterial({
        ...common,
        stencilFunc: NotEqualStencilFunc,
        stencilZPass: KeepStencilOp,
      }),
    )
    mask.renderOrder = OUTLINE_ORDER
    band.renderOrder = OUTLINE_ORDER + 1
    for (const mesh of [mask, band]) {
      mesh.frustumCulled = false
      // Keeps the drawing buffer's size, which the pixel widths are measured against.
      mesh.onBeforeRender = (renderer) => {
        renderer.getDrawingBufferSize(this.resolution.value)
      }
    }
    return [mask, band]
  }
}
