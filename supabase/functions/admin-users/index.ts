// Admin user operations (create / update / set password).
//
// These need the Supabase service role key, which bypasses RLS. That key must
// never reach the browser, so it lives here as an Edge Function secret and the
// client calls this endpoint instead.
//
// Every request must carry the caller's own session JWT. We verify it, then
// look the caller up in `profiles` and require role = 'admin'. A freelancer's
// token — or no token — gets a 403 and never reaches the admin API.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!

// Prefer the new-style secret key (sb_secret_...), set explicitly as a function
// secret. Falls back to the legacy service_role key that Supabase injects
// automatically, so this keeps working either side of disabling legacy API keys.
//
// The custom secret is NOT named SUPABASE_* — that prefix is reserved for
// Supabase's own injected variables and is rejected for user-defined secrets.
// Keys never contain whitespace; strip any that crept in when pasting the secret
const SERVICE_KEY = (
  Deno.env.get('ADMIN_SERVICE_KEY') ??
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ??
  ''
).replace(/\s+/g, '')

if (!SERVICE_KEY) {
  console.error('No secret key available: set ADMIN_SERVICE_KEY as a function secret')
}

// Browser origins allowed to call this function. Set ALLOWED_ORIGINS as a
// comma-separated list; defaults cover the GitHub Pages site and local dev.
const ALLOWED_ORIGINS = (
  Deno.env.get('ALLOWED_ORIGINS') ??
  'https://loop9540.github.io,http://localhost:3000,http://localhost:5173'
)
  .split(',')
  .map(o => o.trim())
  .filter(Boolean)

const MIN_PASSWORD_LENGTH = 6

function cors(origin: string | null) {
  const allowed = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(origin), 'Content-Type': 'application/json' },
  })
}

// Service-role client. Only used after the caller is confirmed to be an admin.
const admin = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false },
})

Deno.serve(async req => {
  const origin = req.headers.get('Origin')

  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(origin) })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405, origin)

  // --- Authenticate the caller -------------------------------------------
  const authHeader = req.headers.get('Authorization') ?? ''
  const token = authHeader.replace(/^Bearer\s+/i, '').trim()
  if (!token) return json({ error: 'Missing authorization token' }, 401, origin)

  const { data: { user }, error: authError } = await admin.auth.getUser(token)
  if (authError || !user) {
    // Log the status only: the message can echo request header values, including the secret key
    console.error('getUser failed, status:', authError?.status)
    return json({ error: 'Invalid or expired session' }, 401, origin)
  }

  // --- Authorize: caller must be an admin in `profiles` -------------------
  // Read from the table, not from user_metadata: metadata is user-writable
  // via updateUser, so trusting it would let anyone promote themselves.
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .single()

  if (profileError || profile?.role !== 'admin') {
    return json({ error: 'Admin access required' }, 403, origin)
  }

  // --- Dispatch -----------------------------------------------------------
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid JSON body' }, 400, origin)
  }

  const { action, id, email, password, name } = body as {
    action?: string; id?: string; email?: string; password?: string; name?: string
  }

  try {
    switch (action) {
      case 'create': {
        if (!email) return json({ error: 'Email is required' }, 400, origin)
        if (!password || password.length < MIN_PASSWORD_LENGTH) {
          return json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` }, 400, origin)
        }
        const { data, error } = await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: { name: name ?? email, role: 'freelancer' },
        })
        if (error) return json({ error: error.message }, 400, origin)
        return json({ id: data.user.id, email: data.user.email }, 200, origin)
      }

      case 'update': {
        if (!id) return json({ error: 'User id is required' }, 400, origin)
        if (!email) return json({ error: 'Email is required' }, 400, origin)
        const { error } = await admin.auth.admin.updateUserById(id, {
          email,
          email_confirm: true,
          user_metadata: { name: name ?? email, role: 'freelancer' },
        })
        if (error) return json({ error: error.message }, 400, origin)
        return json({ ok: true }, 200, origin)
      }

      case 'set_password': {
        if (!id) return json({ error: 'User id is required' }, 400, origin)
        if (!password || password.length < MIN_PASSWORD_LENGTH) {
          return json({ error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` }, 400, origin)
        }
        const { error } = await admin.auth.admin.updateUserById(id, { password })
        if (error) return json({ error: error.message }, 400, origin)
        return json({ ok: true }, 200, origin)
      }

      default:
        return json({ error: `Unknown action: ${action}` }, 400, origin)
    }
  } catch (err) {
    console.error('admin-users failed', err)
    return json({ error: 'Internal error' }, 500, origin)
  }
})
