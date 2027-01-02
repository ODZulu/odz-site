import { useEffect, useMemo, useState } from 'react'
import { createAvatarCache } from './avatar'
import type { SignedUrlCache } from './privateBucket'
import { supabase } from './supabase'

/** One cache for the whole app session, so list rows and the profile page share signed URLs. */
let shared: SignedUrlCache | null = null
export function avatarCache(): SignedUrlCache | null {
  if (!supabase) return null
  shared ??= createAvatarCache(supabase)
  return shared
}

/**
 * Signed URLs for avatar object paths (null/undefined entries are ignored). Rows render their
 * initials until the URLs arrive and whenever a picture cannot be loaded. `version` re-fetches
 * after a replace or remove.
 */
export function useAvatarUrls(paths: ReadonlyArray<string | null | undefined>, version = 0): Map<string, string> {
  const key = useMemo(() => [...new Set(paths.filter((p): p is string => !!p))].sort().join('|'), [paths])
  const [urls, setUrls] = useState<Map<string, string>>(new Map())
  useEffect(() => {
    const cache = avatarCache()
    const wanted = key ? key.split('|') : []
    if (!cache || wanted.length === 0) {
      setUrls(new Map())
      return
    }
    let live = true
    void cache.urls(wanted).then((m) => {
      if (live) setUrls(m)
    })
    return () => {
      live = false
    }
  }, [key, version])
  return urls
}
