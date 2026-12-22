import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useRef, useState } from 'react'
import { useToast } from '../../ui/feedback/use-toast'
import { ADMIN_KEY } from '../session/use-session'
import { ANALYSES_KEY } from './analyses-api'
import {
  type AdminCity,
  CITIES_KEY,
  FEATURED_KEY,
  purgeCity,
  rebuildCity,
  saveFeatured,
  saveHidden,
} from './cities-api'
import { moveOrder, starOrder } from './cities-state'
import {
  failedToast,
  featuredToast,
  hiddenToast,
  movedStatus,
  ORDER_FAILED,
  ORDER_UNAVAILABLE,
  purgedToast,
  rebuiltToast,
} from './cities-text'
import { PurgeCityDialog, type PurgePhase } from './PurgeCityDialog'

/**
 * Reads again everything a change to the cities shows in: the list, the order, the rail. Its
 * promise ends once they are read, so an action counts as under way until the table shows it.
 */
function useRefresh() {
  const client = useQueryClient()
  return () =>
    Promise.all([
      client.invalidateQueries({ queryKey: CITIES_KEY }),
      client.invalidateQueries({ queryKey: [...ADMIN_KEY, 'me'] }),
    ])
}

/** A new featured order to save: a star pressed, or a city moved in the card. */
interface OrderChange {
  order: string[]
  star?: { repo: string; featured: boolean; rank: number }
  move?: { repo: string; rank: number }
}

/**
 * The order of the featured cities. A star adds a city last or takes it out, with a toast; a move
 * in the card says in the card's line that it is saved, or that it is not. Each change shows at
 * once and is worked out from the order shown, which holds the changes not saved yet; they are
 * saved one after the other, in the order they were made. Once none is left to save, the order
 * is read again: after a failure, it shows what the server kept.
 */
export function useFeaturedOrder() {
  const client = useQueryClient()
  const toast = useToast()
  const refresh = useRefresh()
  const [status, setStatus] = useState<string | undefined>(undefined)
  // The cities whose star is being saved.
  const [starring, setStarring] = useState<ReadonlySet<string>>(new Set())
  const pending = useRef(0)
  const save = useMutation({
    // One at a time, in order: the server keeps the last one it gets.
    scope: { id: 'featured-order' },
    mutationFn: (change: OrderChange) => saveFeatured(change.order),
    onSuccess: (_saved, { star, move }) => {
      if (star) {
        toast.show(featuredToast(star.repo, star.featured, star.rank))
      } else if (move) {
        setStatus(movedStatus(move.repo, move.rank))
      }
    },
    onError: (error, { star }) => {
      if (star) {
        toast.show(failedToast(error, { repo: star.repo }).toast)
      } else {
        setStatus(ORDER_FAILED)
      }
    },
    onSettled: async (_saved, _error, { star }) => {
      pending.current -= 1
      if (pending.current === 0) {
        await refresh()
      }
      if (star) {
        setStarring((before) => {
          const after = new Set(before)
          after.delete(star.repo)
          return after
        })
      }
    },
  })
  const apply = (change: OrderChange) => {
    // A reading on its way would draw the order of before.
    void client.cancelQueries({ queryKey: FEATURED_KEY })
    client.setQueryData(FEATURED_KEY, change.order)
    pending.current += 1
    save.mutate(change)
  }
  const star = (repo: string) => {
    const order = client.getQueryData<string[]>(FEATURED_KEY)
    if (!order) {
      toast.show(ORDER_UNAVAILABLE)
      return
    }
    if (starring.has(repo)) {
      return
    }
    const { next, featured, rank } = starOrder(order, repo)
    setStatus(undefined)
    setStarring((before) => new Set(before).add(repo))
    apply({ order: next, star: { repo, featured, rank } })
  }
  const move = (repo: string, to: number) => {
    const order = client.getQueryData<string[]>(FEATURED_KEY)
    if (!order) {
      return
    }
    setStatus(undefined)
    apply({ order: moveOrder(order, repo, to), move: { repo, rank: to + 1 } })
  }
  return { star, move, status, starring }
}

/**
 * Hides a city from the gallery or shows it again, with a toast. Each row has its own: the
 * switch shows what was asked until the table is read again.
 */
export function useHiddenToggle() {
  const toast = useToast()
  const refresh = useRefresh()
  const [asked, setAsked] = useState<ReadonlyMap<string, boolean>>(new Map())
  const save = useMutation({
    mutationFn: ({ repo, hidden }: { repo: string; hidden: boolean }) => saveHidden(repo, hidden),
    onSuccess: (hidden, { repo }) => toast.show(hiddenToast(repo, hidden)),
    onError: (error, { repo }) => toast.show(failedToast(error, { repo }).toast),
    onSettled: async (_hidden, _error, { repo }) => {
      await refresh()
      setAsked((before) => {
        const after = new Map(before)
        after.delete(repo)
        return after
      })
    },
  })
  const toggle = (repo: string, hidden: boolean) => {
    if (asked.has(repo)) {
      return
    }
    setAsked((before) => new Map(before).set(repo, hidden))
    save.mutate({ repo, hidden })
  }
  return { toggle, asked }
}

/** Rebuilds a city at its last commit, with a toast; each row has its own. */
export function useRebuild() {
  const client = useQueryClient()
  const toast = useToast()
  const refresh = useRefresh()
  const [rebuilding, setRebuilding] = useState<ReadonlySet<string>>(new Set())
  const rebuild = useMutation({
    mutationFn: (repo: string) => rebuildCity(repo),
    onSuccess: (rebuilt, repo) => {
      void client.invalidateQueries({ queryKey: ANALYSES_KEY })
      void client.invalidateQueries({ queryKey: [...ADMIN_KEY, 'me'] })
      toast.show(rebuiltToast(repo, rebuilt))
    },
    onError: async (error, repo) => {
      const failed = failedToast(error, { repo, rebuild: true })
      toast.show(failed.toast)
      if (failed.ends) {
        await refresh()
      }
    },
    onSettled: (_rebuilt, _error, repo) =>
      setRebuilding((before) => {
        const after = new Set(before)
        after.delete(repo)
        return after
      }),
  })
  const start = (repo: string) => {
    if (rebuilding.has(repo)) {
      return
    }
    setRebuilding((before) => new Set(before).add(repo))
    rebuild.mutate(repo)
  }
  return { start, rebuilding }
}

type Purgeable = Pick<AdminCity, 'repo' | 'commits' | 'bytes'>

/**
 * The purge of a city: `ask` opens the dialog on a commit, which stays open on a failure, with its
 * Try again, and closes once purged, or once what it would purge is found gone. `onPurged` hears
 * which city lost a commit or went.
 */
export function usePurgeDialog(onPurged: (repo: string) => void): {
  ask: (city: Purgeable, commit: string) => void
  open: boolean
  dialog: ReactNode
} {
  const toast = useToast()
  const refresh = useRefresh()
  const [target, setTarget] = useState<{ city: Purgeable; commit: string } | null>(null)
  const purge = useMutation({
    mutationFn: ({ city, commit }: { city: Purgeable; commit: string | null }) =>
      purgeCity(city.repo, commit),
    onSuccess: (purged, { city, commit }) => {
      setTarget(null)
      onPurged(city.repo)
      void refresh()
      toast.show(purgedToast(city.repo, commit, purged))
    },
    onError: (error, { city, commit }) => {
      const failed = failedToast(error, { repo: city.repo, commit })
      if (failed.ends) {
        setTarget(null)
        void refresh()
        toast.show(failed.toast)
      }
    },
  })
  const phase: PurgePhase = purge.isPending ? 'purging' : purge.isError ? 'failed' : 'asking'
  const dialog = target && (
    <PurgeCityDialog
      key={`${target.city.repo}@${target.commit}`}
      city={target.city}
      commit={target.commit}
      phase={phase}
      // Another choice is another purge: the failure of the last one no longer stands.
      onChoose={() => {
        if (purge.isError) {
          purge.reset()
        }
      }}
      onPurge={(commit) => purge.mutate({ city: target.city, commit })}
      onClose={() => setTarget(null)}
    />
  )
  return {
    ask: (city, commit) => {
      purge.reset()
      setTarget({ city, commit })
    },
    open: target !== null,
    dialog,
  }
}
