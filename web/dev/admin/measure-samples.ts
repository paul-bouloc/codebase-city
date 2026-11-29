// Sample numbers for the admin measures, settings, order and timeline: invented, deterministic.
import type { LinePoint } from '../../src/ui/admin/LineChart'
import type { TimelineStep } from '../../src/ui/admin/StepTimeline'

const DAYS = 30

// "Sep 30" … "Oct 29": the last of them is today.
function dayLabel(offset: number): string {
  const date = new Date(Date.UTC(2026, 9, 29 - (DAYS - 1 - offset)))
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

function series(value: (index: number) => number, text?: (value: number) => string): LinePoint[] {
  return Array.from({ length: DAYS }, (_, index) => {
    const amount = value(index)
    return { label: dayLabel(index), value: amount, text: text?.(amount) }
  })
}

export const ANALYSES_PER_DAY = series(
  (index) => (index === 26 ? 200 : 90 + ((index * 37) % 70) + Math.round(index * 1.2)),
  (value) => (value >= 200 ? `${value} analyses · limit reached 3:12 PM` : `${value} analyses`),
)
// Today is the last day.
ANALYSES_PER_DAY[DAYS - 1] = { label: 'Oct 29', value: 143, text: '143 analyses' }

export const CPU_PER_DAY = series(
  (index) => (index === DAYS - 1 ? 41 : 25 + ((index * 13) % 30)),
  (value) => `${value} min`,
)

export const FAILURES_PER_DAY = series(
  (index) => (index === 18 ? 21 : index === DAYS - 1 ? 6 : (index * 7) % 5),
  (value) => (value === 1 ? '1 failure' : `${value} failures`),
)

export const CHART_TICKS = [0, 7, 14, 21, DAYS - 1].map((index) => ({
  index,
  label: index === DAYS - 1 ? 'Today' : dayLabel(index),
}))

export const FEATURED = [
  { key: 'vercel/next.js', name: 'vercel/next.js' },
  { key: 'fastapi/fastapi', name: 'fastapi/fastapi' },
  { key: 'microsoft/vscode', name: 'microsoft/vscode' },
  {
    key: 'a-long-owner-name/a-repository-name-too-long-for-its-place',
    name: 'a-long-owner-name/a-repository-name-too-long-for-its-place',
  },
]

export const STEP_LABELS = {
  downloading: 'Downloading',
  reading: 'Reading files',
  parsing: 'Parsing',
  resolving: 'Resolving imports',
  mapping: 'Mapping the architecture',
  building: 'Building the city',
}

// The run of the detail page: 2:31 of work after 1:12 in line.
export const DONE_STEPS: TimelineStep[] = [
  {
    key: 'downloading',
    label: STEP_LABELS.downloading,
    state: 'done',
    start: 0,
    duration: 21,
    detail: '38 MB archive',
  },
  {
    key: 'reading',
    label: STEP_LABELS.reading,
    state: 'done',
    start: 21,
    duration: 9,
    detail: '15,212 kept · 1,804 skipped',
  },
  {
    key: 'parsing',
    label: STEP_LABELS.parsing,
    state: 'done',
    start: 30,
    duration: 68,
    detail: '15,212 files',
  },
  {
    key: 'resolving',
    label: STEP_LABELS.resolving,
    state: 'done',
    start: 98,
    duration: 24,
    detail: '41,903 imports · 92% resolved',
  },
  {
    key: 'mapping',
    label: STEP_LABELS.mapping,
    state: 'done',
    start: 122,
    duration: 11,
    detail: '6 islands · 5 layers',
  },
  {
    key: 'building',
    label: STEP_LABELS.building,
    state: 'done',
    start: 133,
    duration: 18,
    detail: 'layout 2.1 MB · 740 KB stored',
  },
]
