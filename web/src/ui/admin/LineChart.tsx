import { type PointerEvent, type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import styles from './LineChart.module.css'
import {
  areaPath,
  type ChartFrame,
  type ChartTick,
  chartPoints,
  fittingTicks,
  linePath,
  nearestIndex,
  niceMax,
  tickAnchor,
  tooltipSide,
  yTicks,
} from './line-chart'

export const CHART_TEXT = {
  table: 'View as a table',
  hideTable: 'Hide the table',
}

export interface LinePoint {
  // The day under the axis and in the tooltip: "Oct 26".
  label: string
  value: number
  // The tooltip's second line, when the value alone says too little: "200 analyses · limit reached".
  text?: string
}

export interface ChartReference {
  value: number
  // "site limit 200".
  label: string
}

interface LineChartProps {
  // Names the series, since there is no legend: "Analyses per day".
  title: string
  // On the right of the title: "today 143".
  current?: string
  points: readonly LinePoint[]
  // The indexes of the points labelled under the axis.
  ticks: readonly ChartTick[]
  reference?: ChartReference
  // A line under the plot: "Oct 18: 21 failures, GitHub outage".
  annotation?: ReactNode
  // Read instead of the picture: "Analyses per day, last 30 days. Today 143."
  summary: string
  // The same numbers as a table, elsewhere on the page: its id, whether it shows, and the way to
  // show or hide it.
  table: { id: string; open: boolean; onToggle: () => void }
  // Until the card is measured; the height stays.
  width?: number
  height?: number
}

// The advance of a character of the axis labels, letter spacing included, rounded up.
const LABEL_CHARACTER = 7

const formatTick = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 1 })

// One series over days: a Harbor line with a light fill, a dashed reference line, and a crosshair
// with a tooltip under the mouse. The tooltip is a convenience: the table carries the numbers.
export function LineChart({
  title,
  current,
  points,
  ticks,
  reference,
  annotation,
  summary,
  table,
  width = 346,
  height = 150,
}: LineChartProps) {
  const [hovered, setHovered] = useState<number | null>(null)
  // Drawn at the card's own width, so that the labels keep their size and the plot its height.
  const plotRef = useRef<HTMLDivElement>(null)
  const [measured, setMeasured] = useState<number | null>(null)
  useLayoutEffect(() => {
    const element = plotRef.current
    if (!element || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) {
        setMeasured(Math.round(entry.contentRect.width))
      }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const chartWidth = measured ?? width
  const frame: ChartFrame = { width: chartWidth, height, left: 30, right: 6, top: 8, bottom: 20 }
  const values = points.map((point) => point.value)
  const max = niceMax(reference ? [...values, reference.value] : values)
  const drawn = chartPoints(values, max, frame)
  const baseline = height - frame.bottom
  const plotRight = chartWidth - frame.right

  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width === 0) {
      return
    }
    const x = ((event.clientX - box.left) / box.width) * chartWidth
    setHovered(nearestIndex(x, points.length, frame))
  }

  const active = hovered === null ? undefined : drawn[hovered]
  const activePoint = hovered === null ? undefined : points[hovered]
  const referenceY = reference ? chartPoints([reference.value], max, frame)[0]?.y : undefined
  // At the top of the axis, the label would leave the plot: it goes under its line.
  const labelBelow = referenceY !== undefined && referenceY - frame.top < 12

  return (
    <figure className={styles.card}>
      <figcaption className={styles.head}>
        <span className={styles.title}>{title}</span>
        {current && <span className={styles.current}>{current}</span>}
      </figcaption>
      <div ref={plotRef} className={styles.plot}>
        <svg
          role="img"
          aria-label={summary}
          width={chartWidth}
          height={height}
          viewBox={`0 0 ${chartWidth} ${height}`}
          className={styles.svg}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setHovered(null)}
        >
          {yTicks(max).map((tick) => {
            const y = chartPoints([tick], max, frame)[0]?.y ?? baseline
            return (
              <g key={tick}>
                <line x1={frame.left} x2={plotRight} y1={y} y2={y} className={styles.grid} />
                <text x={frame.left - 6} y={y} className={styles.yLabel}>
                  {formatTick(tick)}
                </text>
              </g>
            )
          })}
          {fittingTicks(ticks, points.length, frame, LABEL_CHARACTER).map((tick) => {
            const x = drawn[tick.index]?.x
            if (x === undefined) {
              return null
            }
            return (
              <text
                key={tick.index}
                x={x}
                y={height - 4}
                textAnchor={tickAnchor(tick.index, points.length)}
                className={styles.xLabel}
              >
                {tick.label}
              </text>
            )
          })}
          <path d={areaPath(drawn, frame)} className={styles.area} />
          <path d={linePath(drawn)} className={styles.line} />
          {/* A single day has no line to draw: its point stands for it. */}
          {drawn.length === 1 && drawn[0] && (
            <circle cx={drawn[0].x} cy={drawn[0].y} r={4} className={styles.dot} />
          )}
          {reference && referenceY !== undefined && (
            <g>
              <line
                x1={frame.left}
                x2={plotRight}
                y1={referenceY}
                y2={referenceY}
                className={styles.reference}
              />
              <text
                x={plotRight}
                y={labelBelow ? referenceY + 4 : referenceY - 4}
                dominantBaseline={labelBelow ? 'hanging' : undefined}
                className={styles.referenceLabel}
              >
                {reference.label}
              </text>
            </g>
          )}
          {active && (
            <g>
              <line
                x1={active.x}
                x2={active.x}
                y1={frame.top}
                y2={baseline}
                className={styles.crosshair}
              />
              <circle cx={active.x} cy={active.y} r={4} className={styles.dot} />
            </g>
          )}
        </svg>
        {active && activePoint && (
          <div
            role="tooltip"
            className={`${styles.tooltip} ${styles[tooltipSide(active.x, frame)]}`}
            style={{
              left: `${(active.x / chartWidth) * 100}%`,
              top: `${(active.y / height) * 100}%`,
            }}
          >
            <span className={styles.tooltipDay}>{activePoint.label}</span>
            <span>{activePoint.text ?? formatTick(activePoint.value)}</span>
          </div>
        )}
      </div>
      {annotation && <p className={styles.annotation}>{annotation}</p>}
      <button
        type="button"
        className={styles.table}
        aria-expanded={table.open}
        aria-controls={table.open ? table.id : undefined}
        onClick={table.onToggle}
      >
        {table.open ? CHART_TEXT.hideTable : CHART_TEXT.table}
        <span className="visually-hidden">: {title}</span>
      </button>
    </figure>
  )
}
