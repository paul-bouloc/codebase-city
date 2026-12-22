import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'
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
import {
  failedToast,
  featuredToast,
  hiddenToast,
  movedStatus,
  ORDER_FAILED,
  purgedToast,
  rebuiltToast,
} from './cities-text'
import { PurgeCityDialog, type PurgePhase } from './PurgeCityDialog'

/** Reads again everything a change to the cities shows in: the list, the order, the rail. */
function useRefresh() {
  const client = useQueryClient()
  return () => {
    void client.invalidateQueries({ queryKey: CITIES_KEY })
    void client.invalidateQueries({ queryKey: [...ADMIN_KEY, 'me'] })
  }
}

/**
 * The order of the featured cities: a star adds a city at the end or takes it out, with a toast; a
 * move in the card shows at once and says in the card's line that it is saved, or that it is not,
 * the order then as it was.
 */
export function useFeaturedOrder(order: readonly string[] | undefined) {
  const client = useQueryClient()
  const toast = useToast()
  const refresh = useRefresh()
  const [status, setStatus] = useState<string | undefined>(undefined)
  // The city whose star is being saved.
  const [starring, setStarring] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: (next: readonly string[]) => saveFeatured(next),
    onMutate: (next) => {
      const before = client.getQueryData<string[]>(FEATURED_KEY)
      client.setQueryData(FEATURED_KEY, [...next])
      return { before }
    },
    onSuccess: (saved) => {
      client.setQueryData(FEATURED_KEY, saved)
    },
    onError: (_error, _next, context) => {
      if (context?.before) {
        client.setQueryData(FEATURED_KEY, context.before)
      }
    },
    onSettled: refresh,
  })
  const star = (city: Pick<AdminCity, 'repo' | 'featuredRank'>) => {
    if (!order || save.isPending) {
      return
    }
    const featured = city.featuredRank === null
    const next = featured ? [...order, city.repo] : order.filter((repo) => repo !== city.repo)
    setStarring(city.repo)
    save.mutate(next, {
      onSuccess: () => toast.show(featuredToast(city.repo, featured, next.length)),
      onError: (error) => toast.show(failedToast(error, city.repo).toast),
      onSettled: () => setStarring(null),
    })
  }
  const move = (repo: string, to: number) => {
    if (!order) {
      return
    }
    const next = order.filter((other) => other !== repo)
    next.splice(to, 0, repo)
    setStatus(undefined)
    save.mutate(next, {
      onSuccess: () => setStatus(movedStatus(repo, to + 1)),
      onError: () => setStatus(ORDER_FAILED),
    })
  }
  return {
    star,
    move,
    status,
    starring,
  }
}

/** Hides a city from the gallery or shows it again, with a toast. */
export function useHiddenToggle() {
  const toast = useToast()
  const refresh = useRefresh()
  return useMutation({
    mutationFn: ({ city, hidden }: { city: Pick<AdminCity, 'repo'>; hidden: boolean }) =>
      saveHidden(city.repo, hidden),
    onSuccess: (hidden, { city }) => toast.show(hiddenToast(city.repo, hidden)),
    onError: (error, { city }) => toast.show(failedToast(error, city.repo).toast),
    onSettled: refresh,
  })
}

/** Rebuilds a city at its last commit, with a toast; the analyses show it once queued. */
export function useRebuild() {
  const client = useQueryClient()
  const toast = useToast()
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (city: Pick<AdminCity, 'repo'>) => rebuildCity(city.repo),
    onSuccess: (rebuilt, city) => {
      void client.invalidateQueries({ queryKey: ANALYSES_KEY })
      void client.invalidateQueries({ queryKey: [...ADMIN_KEY, 'me'] })
      toast.show(rebuiltToast(city.repo, rebuilt))
    },
    onError: (error, city) => {
      const failed = failedToast(error, city.repo)
      if (failed.ends) {
        refresh()
      }
      toast.show(failed.toast)
    },
  })
}

type Purgeable = Pick<AdminCity, 'repo' | 'commits' | 'bytes'>

/**
 * The purge of a city: `ask` opens the dialog on a commit, which stays open on a failure, with its
 * Try again, and closes once purged, or once the city is found gone.
 */
export function usePurgeDialog(): {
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
      refresh()
      toast.show(purgedToast(city.repo, commit, purged))
    },
    onError: (error, { city }) => {
      const failed = failedToast(error, city.repo)
      if (failed.ends) {
        setTarget(null)
        refresh()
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
