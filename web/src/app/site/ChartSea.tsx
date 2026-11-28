import type { ReactNode } from 'react'
import styles from './ChartSea.module.css'

interface ChartSeaProps {
  // Its size, from the page.
  className?: string
  children?: ReactNode
}

/** The sea of the chart beside a page's text, empty or with a city on it. */
export function ChartSea({ className, children }: ChartSeaProps) {
  return <div className={className ? `${styles.sea} ${className}` : styles.sea}>{children}</div>
}
