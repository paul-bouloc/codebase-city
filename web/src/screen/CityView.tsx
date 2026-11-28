import { useEffect, useRef, useState } from 'react'
import { CityEngine } from '../city/engine/city-engine'
import type { CityLayout } from '../city/world/layout'
import { CityStats } from './CityStats'
import styles from './CityView.module.css'

interface CityViewProps {
  layout: CityLayout
  /** Draw every frame and show the frame rate and draw calls. */
  showStats?: boolean
  /** Called with the engine once it is mounted, and with null when it goes. */
  onEngine?: (engine: CityEngine | null) => void
  /** A city looked at in passing: the GPU that saves power, nothing drawn while out of sight. */
  passing?: boolean
}

/** Mounts the city engine in its parent's whole box. */
export function CityView({ layout, showStats = false, onEngine, passing = false }: CityViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [engine, setEngine] = useState<CityEngine | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) {
      return
    }
    const created = new CityEngine(container, { continuous: showStats, lowPower: passing })
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        created.setSize(entry.contentRect.width, entry.contentRect.height)
      }
    })
    observer.observe(container)
    // The boats sail at 30 frames a second: not for a page scrolled past them.
    const sight = passing
      ? new IntersectionObserver(([entry]) => created.setRunning(entry?.isIntersecting ?? true))
      : null
    sight?.observe(container)
    setEngine(created)
    return () => {
      sight?.disconnect()
      observer.disconnect()
      created.dispose()
      setEngine(null)
    }
  }, [showStats, passing])

  useEffect(() => {
    engine?.load(layout)
  }, [engine, layout])

  useEffect(() => {
    if (!engine) {
      return
    }
    onEngine?.(engine)
    // Unmounted, the view renders no more: its engine is gone, and the parent must know.
    return () => onEngine?.(null)
  }, [engine, onEngine])

  return (
    <div ref={containerRef} className={styles.view}>
      {showStats && engine && <CityStats engine={engine} />}
    </div>
  )
}
