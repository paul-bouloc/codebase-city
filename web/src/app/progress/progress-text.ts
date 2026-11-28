import { exactCount } from '../../ui/display/count-format'

const MIB = 1024 * 1024
const GIB = 1024 * MIB

function trimmed(value: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value)
}

/** Megabytes as the download shows them: "38", "0.4" under ten, "1,204" over a thousand. */
export function megabytes(bytes: number): string {
  const value = bytes / MIB
  return value < 10 ? trimmed(Math.round(value * 10) / 10) : exactCount(Math.round(value))
}

/** "22 / 38 MB", or "22 MB" when GitHub did not tell the archive's size. */
export function downloaded(bytes: number, total: number | null): string {
  return total ? `${megabytes(bytes)} / ${megabytes(total)} MB` : `${megabytes(bytes)} MB`
}

/** A limit in bytes, as a message cites it: "512 MB", "2.5 GB". */
export function sizeLimit(bytes: number): string {
  return bytes >= GIB ? `${trimmed(bytes / GIB)} GB` : `${trimmed(bytes / MIB)} MB`
}

const ORDINALS = new Intl.PluralRules('en-US', { type: 'ordinal' })
const SUFFIXES: Record<string, string> = { one: 'st', two: 'nd', few: 'rd', other: 'th' }

/** "1st in line", "3rd in line", "11th in line". */
export function inLine(position: number): string {
  return `${exactCount(position)}${SUFFIXES[ORDINALS.select(position)] ?? 'th'} in line`
}

/** How long a build waited in the queue: "waited 40 s", "waited 3 min", "waited 1 h 5 min". */
export function waited(from: Date, to: Date): string {
  const seconds = Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000))
  if (seconds < 60) {
    return `waited ${seconds} s`
  }
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) {
    return `waited ${minutes} min`
  }
  const rest = minutes % 60
  return `waited ${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ''}`
}

/** Whole minutes until GitHub lets us in again, one at least. */
export function minutesUntil(then: Date, now: Date): number {
  return Math.max(1, Math.ceil((then.getTime() - now.getTime()) / 60_000))
}

/** "15,212 files", "1 file". */
export function files(count: number): string {
  return `${exactCount(count)} ${count === 1 ? 'file' : 'files'}`
}

/** "41,903 imports", "1 import". */
export function imports(count: number): string {
  return `${exactCount(count)} ${count === 1 ? 'import' : 'imports'}`
}

/** "6 islands", "1 island". */
export function islands(count: number): string {
  return `${exactCount(count)} ${count === 1 ? 'island' : 'islands'}`
}

/** "15,212 kept · 3,904 skipped (generated, vendored, binary)". */
export function keptAndSkipped(kept: number, skipped: number): string {
  return `${exactCount(kept)} kept · ${exactCount(skipped)} skipped (generated, vendored, binary)`
}
