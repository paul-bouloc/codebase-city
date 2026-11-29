// The arithmetic of the steps timeline: durations as people read them, and bars on one time axis.

// "21 s" under a minute, "1:12" from a minute, "1:02:05" from an hour; "<1 s" for a moment that
// is not nothing.
export function formatDuration(seconds: number): string {
  const whole = Math.max(Math.round(seconds), 0)
  if (whole === 0 && seconds > 0) {
    return '<1 s'
  }
  if (whole < 60) {
    return `${whole} s`
  }
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const rest = String(whole % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
}

export interface BarPlace {
  // Shares of the axis, from 0 to 1.
  left: number
  width: number
}

// A bar's place on the axis from the end of the queue (0) to the end of the run (`total`).
export function barPlace(start: number, duration: number, total: number): BarPlace {
  if (total <= 0) {
    return { left: 0, width: 0 }
  }
  const left = Math.min(Math.max(start / total, 0), 1)
  const right = Math.min(Math.max((start + duration) / total, left), 1)
  return { left, width: right - left }
}
