// The return time of maintenance: typed as a time of day on the admin's clock, stored as an instant
// in UTC, and read by each visitor on their own clock.

const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** "15:00": an instant on the clock of this browser. */
export function clockTime(iso: string): string {
  const at = new Date(iso)
  return `${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/**
 * The next time this browser's clock shows `time` ("15:00"), after `now`: today, or tomorrow once
 * it has passed. Null for anything but a time.
 */
export function nextAt(time: string, now: Date): string | null {
  const match = CLOCK.exec(time)
  if (!match) {
    return null
  }
  const at = new Date(now)
  at.setHours(Number(match[1]), Number(match[2]), 0, 0)
  if (at.getTime() <= now.getTime()) {
    at.setDate(at.getDate() + 1)
  }
  return at.toISOString()
}
