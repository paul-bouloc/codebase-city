import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import { ADMIN_KEY, forgetSession, SESSION_KEY } from './use-session'

describe('forgetSession', () => {
  it('ends the session and forgets what the admin read', async () => {
    const client = new QueryClient()
    client.setQueryData(SESSION_KEY, { login: 'octocat' })
    client.setQueryData([...ADMIN_KEY, 'me'], { login: 'octocat', users: 3 })
    client.setQueryData([...ADMIN_KEY, 'audit', '/api/admin/audit'], { total: 1 })
    client.setQueryData(['repo', 'a/b'], { kept: true })

    await forgetSession(client)

    expect(client.getQueryData(SESSION_KEY)).toBeNull()
    expect(client.getQueryCache().findAll({ queryKey: ADMIN_KEY })).toEqual([])
    expect(client.getQueryData(['repo', 'a/b'])).toEqual({ kept: true })
  })
})
