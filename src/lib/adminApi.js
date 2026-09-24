import { supabase } from './supabase'

// Admin user operations run in the `admin-users` Edge Function, which holds
// the service role key. The browser only ever sends the caller's own session
// token — the function verifies it and checks for role='admin' before acting.

const ENDPOINT = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/admin-users`

async function callAdmin(action, payload = {}) {
  const { data: { session } } = await supabase.auth.getSession()
  if (!session) throw new Error('Your session has expired — please sign in again')

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ action, ...payload }),
  })

  const result = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(result.error || 'Request failed')
  return result
}

export const adminCreateUser = ({ email, password, name }) =>
  callAdmin('create', { email, password, name })

export const adminUpdateUser = ({ id, email, name }) =>
  callAdmin('update', { id, email, name })

export const adminSetPassword = ({ id, password }) =>
  callAdmin('set_password', { id, password })
