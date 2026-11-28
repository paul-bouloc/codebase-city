import { hashOf, type ScreenSelection, type SharedCamera } from '../selection/selection-hash'

/** What a link to the view on show is made of. */
export interface ShareView {
  /** The site's address: `https://…`, no trailing slash. */
  origin: string
  owner: string
  repo: string
  /** The commit of the city on show, in full. */
  sha: string
  selection: ScreenSelection | null
  camera: SharedCamera | null
}

/** A commit as people read it. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7)
}

/** The repository's page: the city of its latest analysis. */
export function repoUrl({ origin, owner, repo }: Pick<ShareView, 'origin' | 'owner' | 'repo'>) {
  return `${origin}/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
}

/**
 * The link to this view: its commit (`/at/{sha}`) unless it follows the latest analysis, then
 * its selection and its camera.
 */
export function shareLink(view: ShareView, latest: boolean): string {
  const commit = latest ? '' : `/at/${view.sha}`
  return `${repoUrl(view)}${commit}${hashOf(view.selection, view.camera)}`
}

/** What the link keeps, under its field. */
export function shareHelp(selection: ScreenSelection | null, repo: string): string {
  if (!selection) {
    return 'Keeps the camera.'
  }
  // The root folder has no name of its own: it is the repository's.
  const name = selection.path.split('/').filter(Boolean).at(-1) ?? repo
  const what = selection.kind === 'file' ? 'file' : 'folder'
  return `Keeps the camera and the selected ${what} (${name}).`
}

/** What the switch does, under it. */
export function latestHelp(latest: boolean, sha: string): string {
  return latest
    ? 'The link follows new analyses of the repository.'
    : `Off: the link stays on commit ${shortSha(sha)}, even after a rebuild.`
}

/** The badge for a README: always to the repository's page, whatever the switch says. */
export function badgeMarkdown(view: Pick<ShareView, 'origin' | 'owner' | 'repo'>): string {
  return `[![View as a city](${view.origin}/badge.svg)](${repoUrl(view)})`
}
