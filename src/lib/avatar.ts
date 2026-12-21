import type { SupabaseClient } from '@supabase/supabase-js'
import { createSignedUrlCache, removeObjects, uploadObject, type SignedUrlCache } from './privateBucket'

/**
 * Profile pictures (MVA-212). The type is decided by the file's own first bytes, never by the MIME
 * type or extension the browser reports. The bucket and database repeat the type, size and path
 * rules; only the content sniff and the resize happen here.
 */

export const AVATAR_BUCKET = 'avatars'
/** The largest file a member may pick: camera photos are several MB, and the client shrinks them before upload. */
export const MAX_AVATAR_PICK_BYTES = 10 * 1024 * 1024
/** The bucket's own cap on what is stored (the 512px picture after resizing). */
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024
export const AVATAR_MAX_PX = 512
export const AVATAR_ACCEPT = 'image/jpeg,image/png,image/webp'

export type AvatarMime = 'image/jpeg' | 'image/png' | 'image/webp'
const EXT: Record<AvatarMime, 'jpg' | 'png' | 'webp'> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

export function sniffImage(head: Uint8Array): AvatarMime | null {
  const at = (...bytes: number[]) => bytes.every((b, i) => head[i] === b)
  if (at(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (at(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  // RIFF....WEBP
  if (at(0x52, 0x49, 0x46, 0x46) && head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50) return 'image/webp'
  return null
}

export type AvatarCheck = { ok: true; mime: AvatarMime } | { ok: false; reason: string }

/** `head` is the first few bytes of the file. */
export function validateAvatarFile(file: { size: number }, head: Uint8Array): AvatarCheck {
  if (file.size <= 0) return { ok: false, reason: 'That file is empty.' }
  if (file.size > MAX_AVATAR_PICK_BYTES) return { ok: false, reason: 'Pictures can be at most 10 MB.' }
  const mime = sniffImage(head)
  if (!mime) return { ok: false, reason: 'Use a JPEG, PNG or WebP picture.' }
  return { ok: true, mime }
}

/** The centred square to cut from a w x h image, and the side of the picture to produce (at most 512). */
export function cropPlan(width: number, height: number): { sx: number; sy: number; side: number; out: number } {
  const side = Math.max(1, Math.min(Math.floor(width), Math.floor(height)))
  return {
    sx: Math.floor((width - side) / 2),
    sy: Math.floor((height - side) / 2),
    side,
    out: Math.min(AVATAR_MAX_PX, side),
  }
}

/** `<profile id>/<uuid>.<ext>`: the profile id folder is what the storage policies key on. */
export function avatarPath(profileId: string, uuid: string, mime: AvatarMime): string {
  return `${profileId}/${uuid}.${EXT[mime]}`
}

/** Centre-crops to a square and scales down to at most 512px. Prefers WebP, falls back to JPEG. Browser only. */
export async function resizeToSquare(file: Blob): Promise<{ blob: Blob; mime: AvatarMime } | null> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    return null
  }
  const plan = cropPlan(bitmap.width, bitmap.height)
  const canvas = document.createElement('canvas')
  canvas.width = plan.out
  canvas.height = plan.out
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(bitmap, plan.sx, plan.sy, plan.side, plan.side, 0, 0, plan.out, plan.out)
  bitmap.close()
  const toBlob = (type: AvatarMime) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.85))
  const webp = await toBlob('image/webp')
  if (webp && webp.type === 'image/webp') return { blob: webp, mime: 'image/webp' }
  const jpeg = await toBlob('image/jpeg')
  return jpeg ? { blob: jpeg, mime: 'image/jpeg' } : null
}

// ---------------------------------------------------------------------------------------------
// Upload, replace and remove. `client` is injected so these run against a fake in Tier 1.
// ---------------------------------------------------------------------------------------------

export type AvatarClient = Pick<SupabaseClient, 'storage' | 'rpc'>

export type AvatarResult = { ok: true; path: string | null; leftover: boolean } | { ok: false; reason: string }

/**
 * Upload a new picture, point the profile at it, then delete the one it replaces. If recording
 * the new path fails the new object is deleted again, so a failed save leaves nothing behind.
 * `leftover` is true when the old object could not be deleted (the picture itself did change).
 */
export async function saveAvatar(
  client: AvatarClient,
  cache: SignedUrlCache,
  profileId: string,
  image: { blob: Blob; mime: AvatarMime },
  uuid: string,
): Promise<AvatarResult> {
  if (image.blob.size > MAX_AVATAR_BYTES) return { ok: false, reason: 'That picture is still over 2 MB after resizing. Try a simpler one.' }
  const path = avatarPath(profileId, uuid, image.mime)
  if (!(await uploadObject(client, AVATAR_BUCKET, path, image.blob, image.mime))) {
    return { ok: false, reason: 'Could not upload the picture. Try again.' }
  }
  const { data, error } = await client.rpc('set_own_avatar', { p_path: path })
  if (error) {
    await removeObjects(client, AVATAR_BUCKET, [path])
    return { ok: false, reason: 'Could not save the picture. Try again.' }
  }
  const old = typeof data === 'string' && data !== path ? data : null
  let leftover = false
  if (old) {
    cache.forget(old)
    leftover = !(await removeObjects(client, AVATAR_BUCKET, [old]))
  }
  return { ok: true, path, leftover }
}

/** Remove a picture (own, or another member's for edit_roster / Admin; the database decides). */
export async function removeAvatar(client: AvatarClient, cache: SignedUrlCache, profileId: string): Promise<AvatarResult> {
  const { data, error } = await client.rpc('clear_avatar', { p_profile: profileId })
  if (error) return { ok: false, reason: 'Could not remove the picture. Try again.' }
  const old = typeof data === 'string' ? data : null
  let leftover = false
  if (old) {
    cache.forget(old)
    leftover = !(await removeObjects(client, AVATAR_BUCKET, [old]))
  }
  return { ok: true, path: null, leftover }
}

/**
 * Admin only. After a soft removal the database trigger has cleared the profile's picture and
 * queued its object in `avatar_removals`; this deletes every queued object through the Storage API
 * and drops the queue rows it managed to delete. Anything that fails stays queued and is retried
 * by the next removal's sweep. Resolves to how many objects are still queued.
 */
export async function sweepRemovedAvatars(
  client: Pick<SupabaseClient, 'storage' | 'from'>,
  cache: SignedUrlCache,
): Promise<number> {
  const { data, error } = await client.from('avatar_removals').select('path')
  if (error) return -1
  const paths = ((data ?? []) as Array<{ path: string }>).map((r) => r.path)
  let left = 0
  for (const path of paths) {
    cache.forget(path)
    if (await removeObjects(client, AVATAR_BUCKET, [path])) {
      const del = await client.from('avatar_removals').delete().eq('path', path)
      if (del.error) left += 1
    } else {
      left += 1
    }
  }
  return left
}

export function createAvatarCache(client: Pick<SupabaseClient, 'storage'>): SignedUrlCache {
  return createSignedUrlCache(client, AVATAR_BUCKET)
}
