import { useEffect, useRef } from 'react'
import type { CityMap } from '../../data/generated/CityMap'
import { drawMap, MAP_HEIGHT, MAP_WIDTH } from './draw-map'

interface GalleryMapProps {
  map: CityMap | null
  // Without one, it says nothing: there is no city on it.
  label?: string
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
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={className}
    />
  )
}
