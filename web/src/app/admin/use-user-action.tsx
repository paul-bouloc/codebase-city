import { useMutation, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'
import { useToast } from '../../ui/feedback/use-toast'
import { BlockDialog, type BlockPhase } from './BlockDialog'
import { type AdminUser, actOnUser, USERS_KEY, type UserAction, userKey } from './users-api'
import { ACTION_FAILED, actedToast } from './users-text'

export interface UserActionRequest {
  // The user as shown when the action was asked, for the toast.
  user: Pick<AdminUser, 'login' | 'customQuota' | 'limit'>
  action: UserAction
  // A dialog shows its own failure: no toast then.
  quietFailure?: boolean
}

/**
 * Does an action to a user, from the table or their page: their page takes the answer, the lists
 * and the history are read again, and a toast says what changed.
 */
export function useUserAction() {
  const client = useQueryClient()
  const toast = useToast()
  return useMutation({
    mutationFn: ({ user, action }: UserActionRequest) => actOnUser(user.login, action),
    onSuccess: (acted, { user, action }) => {
      const { changed: _, cancelled: __, ...detail } = acted
      client.setQueryData(userKey(user.login), detail)
      void client.invalidateQueries({ queryKey: [...USERS_KEY, 'list'] })
      void client.invalidateQueries({ queryKey: [...userKey(user.login), 'analyses'] })
      toast.show({ tone: 'success', ...actedToast(action, user, acted) })
    },
    onError: (_error, { quietFailure }) => {
      if (!quietFailure) {
        toast.show({ tone: 'error', ...ACTION_FAILED })
      }
    },
  })
}

type Blockable = UserActionRequest['user']

/**
 * The block of a user, from the table or their page: `ask` opens the dialog, which stays open on a
 * failure, with its Try again, and closes once the user is blocked.
 */
export function useBlockDialog(): { ask: (user: Blockable) => void; dialog: ReactNode } {
  const block = useUserAction()
  const [target, setTarget] = useState<Blockable | null>(null)
  const phase: BlockPhase = block.isPending ? 'blocking' : block.isError ? 'failed' : 'asking'
  const dialog = target && (
    <BlockDialog
      key={target.login}
      login={target.login}
      phase={phase}
      onBlock={(reason) =>
        block.mutate(
          { user: target, action: { kind: 'block', reason }, quietFailure: true },
          { onSuccess: () => setTarget(null) },
        )
      }
      onClose={() => setTarget(null)}
    />
  )
  return {
    ask: (user) => {
      block.reset()
      setTarget(user)
    },
    dialog,
  }
}
