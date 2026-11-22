import {
  Float32BufferAttribute,
  Group,
  InstancedBufferGeometry,
  type IUniform,
  Matrix4,
  Mesh,
  type ShaderMaterial,
  Vector2,
  Vector3,
} from 'three'
import { buildingGeometry } from '../buildings/archetype-geometry'
import type { PlacedBuilding } from '../buildings/placed-buildings'
import { type MarkStyle, outlineMeshes } from './building-marks'
import { INK } from './ink'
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
    this.discs = disc ? new RingSet(disc, pixelRatio) : null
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
    const shapes = placed.map(({ building }) => buildingGeometry(building))
    const positions = new Float32Array(
      shapes.reduce((sum, triangles) => sum + triangles.length * 9, 0),
    )
    const turn = new Matrix4()
    const point = new Vector3()
    let at = 0
    placed.forEach(({ building, position, angle }, index) => {
      turn.makeRotationY(angle).setPosition(...position)
      for (const triangle of shapes[index] ?? []) {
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
          positions[at++] = point.x
          positions[at++] = point.y
          positions[at++] = point.z
        }
      }
    })
    const geometry = new InstancedBufferGeometry()
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
    return outlineMeshes(geometry, outlineVertex, {}, this.style, this.pixelRatio, this.resolution)
  }
}
