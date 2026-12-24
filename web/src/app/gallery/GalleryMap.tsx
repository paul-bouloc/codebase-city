import { useEffect, useRef } from 'react'
import type { CityMap } from '../../data/generated/CityMap'
import { drawMap, MAP_HEIGHT, MAP_WIDTH } from './draw-map'

interface GalleryMapProps {
  map: CityMap | null
  label: string
  className?: string
}

/** A city from above, drawn from the few kilobytes that came with its card. */
export function GalleryMap({ map, label, className }: GalleryMapProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const context = ref.current?.getContext('2d')
    if (context) {
      drawMap(context, map)
    }
  }, [map])
  return (
    <canvas
      ref={ref}
      width={MAP_WIDTH}
      height={MAP_HEIGHT}
      role="img"
      aria-label={label}
      className={className}
    />
  )
}
