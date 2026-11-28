import { useCallback, useMemo } from 'react'
import type { CityEngine } from '../../city/engine/city-engine'
import { cityFromResult } from '../../city/world/from-result'
import type { AnalysisResult } from '../../data/generated/AnalysisResult'
import { CityView } from '../../screen/CityView'

interface ProgressCityProps {
  result: AnalysisResult
  // Once the city is drawn.
  onDrawn: () => void
}

/** The city just built, in the progress figure: loaded with three.js, apart from the page. */
export function ProgressCity({ result, onDrawn }: ProgressCityProps) {
  const layout = useMemo(() => cityFromResult(result), [result])
  const onEngine = useCallback(
    (engine: CityEngine | null) => {
      if (engine) {
        onDrawn()
      }
    },
    [onDrawn],
  )
  return <CityView layout={layout} onEngine={onEngine} />
}
