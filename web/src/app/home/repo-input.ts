import { type RepoName, repoName } from '../routes/repo-name'

/** What the home page's field holds, once read: a repository, and the branch pasted with it. */
export interface RepoInput {
  name: RepoName
  // From a `/tree/<branch>` or `/blob/<branch>` address; only the default branch is built.
  branch: string | null
}

const SCHEME = /^https?:\/\//i
const HOST = /^(?:www\.)?github\.com\//i

/**
 * Reads `https://github.com/o/r`, `github.com/o/r` or `o/r`, with or without `.git`, a trailing
 * slash, or a `/tree/…` or `/blob/…` tail. Anything else, another host included, is null.
 */
export function readRepoInput(text: string): RepoInput | null {
  let rest = text.trim()
  const hadScheme = SCHEME.test(rest)
  rest = rest.replace(SCHEME, '')
  if (HOST.test(rest)) {
    rest = rest.replace(HOST, '')
  } else if (hadScheme) {
    return null
  }
  rest = rest.replace(/[?#].*$/, '')
  const parts = rest.split('/')
  while (parts.length > 2 && parts.at(-1) === '') {
    parts.pop()
  }
  const [owner, repo = '', ...tail] = parts
  const name = repoName(owner, repo.replace(/\.git$/i, ''))
  if (!name) {
    return null
  }
  if (tail.length === 0 || (tail.length === 1 && tail[0] === '')) {
    return { name, branch: null }
  }
  const [kind, branch] = tail
  if ((kind === 'tree' || kind === 'blob') && branch) {
    return { name, branch: decodedSegment(branch) }
  }
  return null
}

function decodedSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}
