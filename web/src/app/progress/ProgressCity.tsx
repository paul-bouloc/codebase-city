import { useEffect, useMemo, useState } from 'react'
import type { CityEngine } from '../../city/engine/city-engine'
import { cityFromResult } from '../../city/world/from-result'
import type { AnalysisResult } from '../../data/generated/AnalysisResult'
import { CityView } from '../../screen/CityView'

interface ProgressCityProps {
  result: AnalysisResult
  // Once the city is on screen.
  onDrawn: () => void
}

/** The city just built, in the progress figure: loaded with three.js, apart from the page. */
export function ProgressCity({ result, onDrawn }: ProgressCityProps) {
  const layout = useMemo(() => cityFromResult(result), [result])
  const [engine, setEngine] = useState<CityEngine | null>(null)
  useEffect(() => {
    if (!engine) {
      return
    }
    // The view loads the city before it hands its engine over; the engine draws it on its next
    // frame, and the frame after that one is painted.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(onDrawn)
    })
    return () => cancelAnimationFrame(frame)
  }, [engine, onDrawn])
  return <CityView layout={layout} onEngine={setEngine} />
}
