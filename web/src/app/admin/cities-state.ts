/** What a star does to the order of the featured cities: adds the city last, or takes it out. */
export function starOrder(
  order: readonly string[],
  repo: string,
): { next: string[]; featured: boolean; rank: number } {
  const at = order.indexOf(repo)
  if (at === -1) {
    return { next: [...order, repo], featured: true, rank: order.length + 1 }
  }
  return { next: order.filter((other) => other !== repo), featured: false, rank: at + 1 }
}

/** The order once `repo` moved to `to`, from 0; the order as it is for a city it does not hold. */
export function moveOrder(order: readonly string[], repo: string, to: number): string[] {
  if (!order.includes(repo)) {
    return [...order]
  }
  const next = order.filter((other) => other !== repo)
  next.splice(Math.max(0, Math.min(to, next.length)), 0, repo)
  return next
}

/** A city's rank among the featured ones, from 1; null when it is not featured. */
export function featuredRank(order: readonly string[] | undefined, repo: string): number | null {
  const at = order?.indexOf(repo) ?? -1
  return at === -1 ? null : at + 1
}

/**
 * The page to go back to when the one shown came back empty though cities remain, as after
 * purging the last row of the last page; null when the page is fine.
 */
export function pageToShow(
  list: { total: number; pageSize: number; cities: readonly unknown[] } | undefined,
  page: number,
): number | null {
  if (!list || list.cities.length > 0 || list.total === 0 || page === 1) {
    return null
  }
  return Math.max(1, Math.ceil(list.total / list.pageSize))
}
