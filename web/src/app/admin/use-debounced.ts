import { useEffect, useState } from 'react'

/**
 * `value`, once it has stayed the same for `delay` ms: a search asks once typing pauses. An empty
 * string settles at once, in the same render: clearing a search, as a button does, asks once.
 */
export function useDebounced<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), delay)
    return () => window.clearTimeout(timer)
  }, [value, delay])
  return value === '' ? value : settled
}
