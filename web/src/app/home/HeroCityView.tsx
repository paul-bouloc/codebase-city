import { useMemo } from 'react'
import { cityFromResult } from '../../city/world/from-result'
import type { AnalysisResult } from '../../data/generated/AnalysisResult'
import { CityView } from '../../screen/CityView'
import styles from './HeroCity.module.css'

/** The city drawn whole and still: no hover, no click, no labels to read. Loaded apart. */
export function HeroCityView({ result }: { result: AnalysisResult }) {
  const layout = useMemo(() => cityFromResult(result), [result])
  return (
    <div className={styles.view} inert>
      <CityView layout={layout} passing />
    </div>
  )
}
