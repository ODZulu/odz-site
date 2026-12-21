import { describe, expect, it, vi } from 'vitest'
import {
  avatarPath,
  cropPlan,
  MAX_AVATAR_BYTES,
  MAX_AVATAR_PICK_BYTES,
  removeAvatar,
  saveAvatar,
  sniffImage,
  sweepRemovedAvatars,
  validateAvatarFile,
  type AvatarClient,
} from './avatar'
import type { SignedUrlCache } from './privateBucket'

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50])
const UID = '00000000-0000-0000-0000-0000000000a1'
const UUID = '11111111-1111-4111-8111-111111111111'

describe('type check by the file own bytes', () => {
  it('recognises JPEG, PNG and WebP', () => {
    expect(sniffImage(JPEG)).toBe('image/jpeg')
    expect(sniffImage(PNG)).toBe('image/png')
    expect(sniffImage(WEBP)).toBe('image/webp')
  })
  it('refuses everything else, whatever the name or claimed type', () => {
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull()
    expect(sniffImage(new TextEncoder().encode('GIF89a'))).toBeNull()
    expect(sniffImage(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45]))).toBeNull() // RIFF WAVE
    expect(sniffImage(new Uint8Array())).toBeNull()
  })
  it('validates size and type with a clear reason', () => {
    expect(validateAvatarFile({ size: 1000 }, PNG)).toEqual({ ok: true, mime: 'image/png' })
    expect(validateAvatarFile({ size: MAX_AVATAR_BYTES + 1 }, JPEG).ok).toBe(true) // a 3 MB camera photo is fine to pick
    expect(validateAvatarFile({ size: MAX_AVATAR_PICK_BYTES }, JPEG).ok).toBe(true)
    expect(validateAvatarFile({ size: MAX_AVATAR_PICK_BYTES + 1 }, JPEG)).toEqual({ ok: false, reason: 'Pictures can be at most 10 MB.' })
    expect(validateAvatarFile({ size: 0 }, JPEG)).toEqual({ ok: false, reason: 'That file is empty.' })
    expect(validateAvatarFile({ size: 10 }, new TextEncoder().encode('MZ......'))).toEqual({ ok: false, reason: 'Use a JPEG, PNG or WebP picture.' })
  })
})

describe('square crop', () => {
  it('centres the square and caps the output at 512px', () => {
    expect(cropPlan(4000, 3000)).toEqual({ sx: 500, sy: 0, side: 3000, out: 512 })
    expect(cropPlan(3000, 4000)).toEqual({ sx: 0, sy: 500, side: 3000, out: 512 })
    expect(cropPlan(300, 300)).toEqual({ sx: 0, sy: 0, side: 300, out: 300 })
    expect(cropPlan(200, 101)).toEqual({ sx: 49, sy: 0, side: 101, out: 101 })
  })
  it('never produces a zero-size picture', () => {
    expect(cropPlan(0, 0).out).toBeGreaterThanOrEqual(1)
  })
})

describe('storage path', () => {
  it('is keyed by profile id and matches the database shape', () => {
    const shape = new RegExp(`^${UID}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(jpg|png|webp)$`)
    expect(avatarPath(UID, UUID, 'image/webp')).toMatch(shape)
    expect(avatarPath(UID, UUID, 'image/jpeg')).toMatch(shape)
    expect(avatarPath(UID, UUID, 'image/png')).toMatch(shape)
  })
})

function fake(opts: { old?: string | null; rpcError?: boolean; uploadError?: boolean; removeError?: boolean } = {}) {
  const upload = vi.fn(async () => ({ data: null, error: opts.uploadError ? { message: 'x' } : null }))
  const remove = vi.fn(async () => ({ data: null, error: opts.removeError ? { message: 'x' } : null }))
  const rpc = vi.fn(async () => ({ data: opts.old ?? null, error: opts.rpcError ? { message: 'x' } : null }))
  const client = { storage: { from: () => ({ upload, remove }) }, rpc } as unknown as AvatarClient
  const forget = vi.fn()
  const cache = { urls: vi.fn(), forget } as unknown as SignedUrlCache
  return { client, cache, upload, remove, rpc, forget }
}
const image = { blob: new Blob(['fake-image-bytes']), mime: 'image/webp' as const }
const OLD = `${UID}/22222222-2222-4222-8222-222222222222.webp`

describe('save (upload and replace)', () => {
  it('first upload: stores the object and records its path, deletes nothing', async () => {
    const f = fake()
    const r = await saveAvatar(f.client, f.cache, UID, image, UUID)
    expect(r).toEqual({ ok: true, path: `${UID}/${UUID}.webp`, leftover: false })
    expect(f.rpc).toHaveBeenCalledWith('set_own_avatar', { p_path: `${UID}/${UUID}.webp` })
    expect(f.remove).not.toHaveBeenCalled()
  })
  it('replace: deletes the old object after the new path is recorded (no orphan)', async () => {
    const f = fake({ old: OLD })
    const r = await saveAvatar(f.client, f.cache, UID, image, UUID)
    expect(r.ok && r.leftover).toBe(false)
    expect(f.remove).toHaveBeenCalledWith([OLD])
    expect(f.forget).toHaveBeenCalledWith(OLD)
    expect(f.upload.mock.invocationCallOrder[0]!).toBeLessThan(f.rpc.mock.invocationCallOrder[0]!)
    expect(f.rpc.mock.invocationCallOrder[0]!).toBeLessThan(f.remove.mock.invocationCallOrder[0]!)
  })
  it('replace: says so when the old object could not be deleted', async () => {
    const r = await saveAvatar(fake({ old: OLD, removeError: true }).client, fake().cache, UID, image, UUID)
    expect(r).toMatchObject({ ok: true, leftover: true })
  })
  it('a failed save deletes the object it just uploaded', async () => {
    const f = fake({ rpcError: true })
    const r = await saveAvatar(f.client, f.cache, UID, image, UUID)
    expect(r.ok).toBe(false)
    expect(f.remove).toHaveBeenCalledWith([`${UID}/${UUID}.webp`])
  })
  it('a failed upload records nothing', async () => {
    const f = fake({ uploadError: true })
    expect((await saveAvatar(f.client, f.cache, UID, image, UUID)).ok).toBe(false)
    expect(f.rpc).not.toHaveBeenCalled()
  })
  it('refuses a result still over 2 MB after resizing, before sending anything', async () => {
    const f = fake()
    const big = { blob: new Blob([new Uint8Array(MAX_AVATAR_BYTES + 1)]), mime: 'image/webp' as const }
    expect(await saveAvatar(f.client, f.cache, UID, big, UUID)).toEqual({ ok: false, reason: 'That picture is still over 2 MB after resizing. Try a simpler one.' })
    expect(f.upload).not.toHaveBeenCalled()
  })
})

describe('remove', () => {
  it('clears the profile, then deletes the stored object', async () => {
    const f = fake({ old: OLD })
    expect(await removeAvatar(f.client, f.cache, UID)).toEqual({ ok: true, path: null, leftover: false })
    expect(f.rpc).toHaveBeenCalledWith('clear_avatar', { p_profile: UID })
    expect(f.remove).toHaveBeenCalledWith([OLD])
  })
  it('with no picture there is nothing to delete', async () => {
    const f = fake()
    expect((await removeAvatar(f.client, f.cache, UID)).ok).toBe(true)
    expect(f.remove).not.toHaveBeenCalled()
  })
  it('a refused call (not allowed) deletes nothing', async () => {
    const f = fake({ rpcError: true })
    expect((await removeAvatar(f.client, f.cache, UID)).ok).toBe(false)
    expect(f.remove).not.toHaveBeenCalled()
  })
})

describe('sweep after a soft removal', () => {
  function sweepFake(paths: string[], removeFails: string[] = []) {
    const deleted: string[] = []
    const client = {
      storage: { from: () => ({ remove: async (p: string[]) => ({ data: null, error: removeFails.includes(p[0]!) ? { message: 'x' } : null }) }) },
      from: () => ({
        select: async () => ({ data: paths.map((path) => ({ path })), error: null }),
        delete: () => ({ eq: async (_c: string, path: string) => (deleted.push(path), { error: null }) }),
      }),
    } as unknown as Parameters<typeof sweepRemovedAvatars>[0]
    return { client, deleted }
  }
  it('deletes each queued object and its queue row', async () => {
    const s = sweepFake([OLD])
    expect(await sweepRemovedAvatars(s.client, { urls: vi.fn(), forget: vi.fn() } as unknown as SignedUrlCache)).toBe(0)
    expect(s.deleted).toEqual([OLD])
  })
  it('keeps the queue row when the object could not be deleted', async () => {
    const s = sweepFake([OLD], [OLD])
    expect(await sweepRemovedAvatars(s.client, { urls: vi.fn(), forget: vi.fn() } as unknown as SignedUrlCache)).toBe(1)
    expect(s.deleted).toEqual([])
  })
})
