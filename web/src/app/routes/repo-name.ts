/** A repository named in the address bar, as GitHub spells names. */
export interface RepoName {
  owner: string
  repo: string
}

// The server's rule (`RepoName::parse`): anything else is not a repository page but a 404.
const OWNER = /^[A-Za-z0-9-]{1,39}$/
const REPO = /^[A-Za-z0-9._-]{1,100}$/

export function repoName(owner: string | undefined, repo: string | undefined): RepoName | null {
  if (!owner || !repo || !OWNER.test(owner) || !REPO.test(repo) || repo === '.' || repo === '..') {
    return null
  }
  return { owner, repo }
}

export function fullName({ owner, repo }: RepoName): string {
  return `${owner}/${repo}`
}
