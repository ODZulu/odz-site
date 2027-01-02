import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Shared helper for PRIVATE Supabase Storage buckets (MVA-212; the minutes bucket predates it and
 * can move over later). A private bucket has no public URLs: every read is a short-lived signed
 * URL, which Storage only issues to a caller its select policy allows, so anon gets nothing.
 *
 * The bucket's policies (not this file) decide who may read, write and delete. This file only
 * wraps the calls, batches and caches the signed URLs, and keeps the failure handling in one place.
 */

/** The slice of the Supabase client this helper uses; tests pass a fake. */
export type StorageClient = Pick<SupabaseClient, 'storage'>

/** Signed URLs live an hour; the cache hands out a fresh one once less than a minute is left. */
export const SIGNED_URL_TTL_SECONDS = 3600
const REFRESH_MARGIN_MS = 60_000

export type SignedUrlCache = {
  /** Signed URLs for these object paths. A path with no object, or one the caller may not read, is left out. */
  urls(paths: readonly string[]): Promise<Map<string, string>>
  /** Drop a path (after a delete or replace) so it is never served from the cache again. */
  forget(path: string): void
}

export function createSignedUrlCache(
  client: StorageClient,
  bucket: string,
  now: () => number = Date.now,
  ttlSeconds: number = SIGNED_URL_TTL_SECONDS,
): SignedUrlCache {
  const held = new Map<string, { url: string; expires: number }>()
  return {
    async urls(paths) {
      const out = new Map<string, string>()
      const need: string[] = []
      for (const p of new Set(paths)) {
        const hit = held.get(p)
        if (hit && hit.expires - REFRESH_MARGIN_MS > now()) out.set(p, hit.url)
        else need.push(p)
      }
      if (need.length > 0) {
        const { data, error } = await client.storage.from(bucket).createSignedUrls(need, ttlSeconds)
        if (!error) {
          for (const row of data ?? []) {
            if (row.path && row.signedUrl && !row.error) {
              held.set(row.path, { url: row.signedUrl, expires: now() + ttlSeconds * 1000 })
              out.set(row.path, row.signedUrl)
            }
          }
        }
      }
      return out
    },
    forget(path) {
      held.delete(path)
    },
  }
}

/** Uploads a new object. Never overwrites (no upsert): a replace uses a new path. */
export async function uploadObject(
  client: StorageClient,
  bucket: string,
  path: string,
  body: Blob,
  contentType: string,
): Promise<boolean> {
  const { error } = await client.storage.from(bucket).upload(path, body, { contentType, upsert: false })
  return !error
}

/** Deletes objects. Resolves false if Storage refused or failed, so the caller can say so. */
export async function removeObjects(client: StorageClient, bucket: string, paths: readonly string[]): Promise<boolean> {
  if (paths.length === 0) return true
  const { error } = await client.storage.from(bucket).remove([...paths])
  return !error
}
