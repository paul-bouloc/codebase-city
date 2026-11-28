/** How `DELETE /api/me` ended. */
export type DeleteOutcome =
  | 'deleted'
  // No session any more (expired meanwhile): the account may well still exist.
  | 'signed-out'
  // Network, server or database: nothing was removed.
  | 'failed'

export function deleteOutcome(status: number): DeleteOutcome {
  if (status === 204) {
    return 'deleted'
  }
  return status === 401 ? 'signed-out' : 'failed'
}

/** Deletes the signed-in user's account; never throws. */
export async function deleteAccount(): Promise<DeleteOutcome> {
  try {
    const response = await fetch('/api/me', { method: 'DELETE' })
    return deleteOutcome(response.status)
  } catch {
    return 'failed'
  }
}
