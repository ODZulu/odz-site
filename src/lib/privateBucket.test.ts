import { describe, expect, it, vi } from 'vitest'
import { createSignedUrlCache, removeObjects, uploadObject, type StorageClient } from './privateBucket'

function fakeClient(opts: { signError?: boolean; missing?: string[]; uploadError?: boolean; removeError?: boolean } = {}) {
  const createSignedUrls = vi.fn(async (paths: string[]) => ({
    data: opts.signError
      ? null
      : paths.map((p) => (opts.missing?.includes(p) ? { path: p, signedUrl: '', error: 'Object not found' } : { path: p, signedUrl: `https://fake.invalid/sign/${p}`, error: null })),
    error: opts.signError ? { message: 'denied' } : null,
  }))
  const upload = vi.fn(async () => ({ data: null, error: opts.uploadError ? { message: 'x' } : null }))
  const remove = vi.fn(async () => ({ data: null, error: opts.removeError ? { message: 'x' } : null }))
  const from = vi.fn(() => ({ createSignedUrls, upload, remove }))
  return { client: { storage: { from } } as unknown as StorageClient, createSignedUrls, upload, remove, from }
}

describe('signed URL cache', () => {
  it('signs once, serves repeats from the cache, and batches the missing paths', async () => {
    const f = fakeClient()
    const cache = createSignedUrlCache(f.client, 'avatars', () => 0)
    const first = await cache.urls(['a/1.webp', 'a/1.webp', 'b/2.webp'])
    expect([...first.keys()].sort()).toEqual(['a/1.webp', 'b/2.webp'])
    expect(f.createSignedUrls).toHaveBeenCalledTimes(1)
    expect(f.createSignedUrls.mock.calls[0]![0]).toEqual(['a/1.webp', 'b/2.webp'])
    await cache.urls(['a/1.webp'])
    expect(f.createSignedUrls).toHaveBeenCalledTimes(1)
    await cache.urls(['a/1.webp', 'c/3.webp'])
    expect(f.createSignedUrls.mock.calls[1]![0]).toEqual(['c/3.webp'])
  })

  it('signs again once less than a minute of the lifetime is left', async () => {
    const f = fakeClient()
    let t = 0
    const cache = createSignedUrlCache(f.client, 'avatars', () => t, 3600)
    await cache.urls(['a/1.webp'])
    t = 3600_000 - 61_000
    await cache.urls(['a/1.webp'])
    expect(f.createSignedUrls).toHaveBeenCalledTimes(1)
    t = 3600_000 - 59_000
    await cache.urls(['a/1.webp'])
    expect(f.createSignedUrls).toHaveBeenCalledTimes(2)
  })

  it('leaves out paths Storage would not sign, and returns nothing if signing is refused', async () => {
    const missing = createSignedUrlCache(fakeClient({ missing: ['a/1.webp'] }).client, 'avatars')
    expect([...(await missing.urls(['a/1.webp', 'b/2.webp'])).keys()]).toEqual(['b/2.webp'])
    const refused = createSignedUrlCache(fakeClient({ signError: true }).client, 'avatars')
    expect((await refused.urls(['a/1.webp'])).size).toBe(0)
  })

  it('forget() drops a path so it is signed again', async () => {
    const f = fakeClient()
    const cache = createSignedUrlCache(f.client, 'avatars', () => 0)
    await cache.urls(['a/1.webp'])
    cache.forget('a/1.webp')
    await cache.urls(['a/1.webp'])
    expect(f.createSignedUrls).toHaveBeenCalledTimes(2)
  })
})

describe('upload and remove', () => {
  it('uploads without upsert, to the named bucket', async () => {
    const f = fakeClient()
    expect(await uploadObject(f.client, 'avatars', 'a/1.webp', new Blob(['x']), 'image/webp')).toBe(true)
    expect(f.from).toHaveBeenCalledWith('avatars')
    expect(f.upload).toHaveBeenCalledWith('a/1.webp', expect.any(Blob), { contentType: 'image/webp', upsert: false })
    expect(await uploadObject(fakeClient({ uploadError: true }).client, 'avatars', 'a/1.webp', new Blob(['x']), 'image/webp')).toBe(false)
  })

  it('remove reports failure, and does nothing for an empty list', async () => {
    const f = fakeClient()
    expect(await removeObjects(f.client, 'avatars', [])).toBe(true)
    expect(f.remove).not.toHaveBeenCalled()
    expect(await removeObjects(f.client, 'avatars', ['a/1.webp'])).toBe(true)
    expect(await removeObjects(fakeClient({ removeError: true }).client, 'avatars', ['a/1.webp'])).toBe(false)
  })
})
