import { randomBytes } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { expect, test, type Page } from '@playwright/test'
import { admin, asUser, cleanup, hasBackend, resetInviteAttempts, seedUser, type SeededUser } from './helpers/backend'

test.skip(!hasBackend, 'needs a local Supabase stack (see docs/TESTING.md)')

test.beforeEach(async () => {
  await resetInviteAttempts()
})
test.afterAll(async () => {
  // Remove any avatar objects the run left (objects are not deleted with their users).
  const a = admin()
  const { data: folders } = await a.storage.from('avatars').list('', { limit: 1000 })
  for (const f of folders ?? []) {
    const { data: files } = await a.storage.from('avatars').list(f.name, { limit: 1000 })
    if (files?.length) await a.storage.from('avatars').remove(files.map((x) => `${f.name}/${x.name}`))
  }
  await a.from('avatar_removals').delete().neq('path', '')
  await cleanup()
})

// ---- synthetic fixtures: generated here, nothing real, nothing committed -------------------------

function crc32(buf: Buffer): number {
  let c = ~0
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
/** A solid-colour PNG (an obviously fake picture). */
function makePng(w: number, h: number, [r, g, b]: [number, number, number]): Buffer {
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())])
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
/** A noise PNG (incompressible, so about w*h*3 bytes): a stand-in for a big camera photo. */
function makeNoisePng(w: number, h: number): Buffer {
  const raw = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), randomBytes(w * 3)])))
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 0 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
const RED = makePng(1200, 800, [200, 30, 30])
const BLUE = makePng(640, 640, [30, 30, 200])

async function signIn(page: Page, u: SeededUser) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(u.email)
  await page.getByLabel('Password').fill(u.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/hq$/)
}

const stored = async (uid: string) => ((await admin().storage.from('avatars').list(uid)).data ?? []).map((f) => f.name)
const profilePath = async (uid: string) =>
  ((await admin().from('profiles').select('avatar_path').eq('id', uid).single()).data as { avatar_path: string | null }).avatar_path

async function chooseFile(page: Page, file: { name: string; mimeType: string; buffer: Buffer }) {
  await page.getByLabel('Choose a picture').setInputFiles(file)
}

test('a member uploads, replaces and removes their picture; the old object is deleted each time', async ({ page }) => {
  const me = await seedUser('member', 'av-me')
  const viewer = await seedUser('member', 'av-view')
  await signIn(page, me)
  await page.goto('/me')

  // No picture yet: initials, an Upload button, no Remove button.
  await expect(page.getByRole('button', { name: 'Upload picture' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Remove picture' })).toHaveCount(0)

  // Upload: cut to a 512px square, stored under my id, shown on the page.
  await chooseFile(page, { name: 'e2e-red.png', mimeType: 'image/png', buffer: RED })
  await expect(page.getByRole('status').filter({ hasText: 'Picture saved.' })).toBeVisible()
  const first = await profilePath(me.id)
  expect(first).toMatch(new RegExp(`^${me.id}/[0-9a-f-]{36}\\.(webp|jpg)$`))
  expect(await stored(me.id)).toEqual([first!.split('/')[1]])
  const img = page.locator('.odz-avatar--lg img')
  await expect(img).toBeVisible()
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(512)
  expect(await img.evaluate((i: HTMLImageElement) => i.naturalHeight)).toBe(512)

  // Replace: new object, the old one is gone, nothing orphaned.
  await chooseFile(page, { name: 'e2e-blue.png', mimeType: 'image/png', buffer: BLUE })
  await expect(page.getByRole('status').filter({ hasText: 'Picture saved.' })).toBeVisible()
  const second = await profilePath(me.id)
  expect(second).not.toBe(first)
  expect(await stored(me.id)).toEqual([second!.split('/')[1]])

  // Another member sees it on the roster (a signed URL, not a public one).
  const other = await page.context().browser()!.newPage()
  await signIn(other, viewer)
  await other.goto('/roster')
  const row = other.getByRole('link', { name: me.callsign })
  await expect(row.locator('img')).toBeVisible()
  const src = await row.locator('img').getAttribute('src')
  expect(src).toContain('/object/sign/avatars/')
  expect(src).toContain('token=')
  await other.close()

  // Remove: profile cleared, object deleted, initials back.
  await page.getByRole('button', { name: 'Remove picture' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Picture removed.' })).toBeVisible()
  expect(await profilePath(me.id)).toBeNull()
  expect(await stored(me.id)).toEqual([])
  await expect(page.locator('.odz-avatar--lg img')).toHaveCount(0)
})

test('a 3 MB camera-sized picture is accepted, and what is stored is a small 512px square', async ({ page }) => {
  const me = await seedUser('member', 'av-camera')
  await signIn(page, me)
  await page.goto('/me')
  const photo = makeNoisePng(1000, 1000)
  expect(photo.length).toBeGreaterThan(2 * 1024 * 1024)
  expect(photo.length).toBeLessThan(10 * 1024 * 1024)
  await chooseFile(page, { name: 'e2e-camera.png', mimeType: 'image/png', buffer: photo })
  await expect(page.getByRole('status').filter({ hasText: 'Picture saved.' })).toBeVisible()
  const files = (await admin().storage.from('avatars').list(me.id)).data ?? []
  expect(files).toHaveLength(1)
  expect(files[0]!.metadata?.size as number).toBeLessThanOrEqual(2 * 1024 * 1024)
  const img = page.locator('.odz-avatar--lg img')
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(512)
})

test('a wrong type or an oversize file shows a clear error and stores nothing', async ({ page }) => {
  const me = await seedUser('member', 'av-bad')
  await signIn(page, me)
  await page.goto('/me')

  await chooseFile(page, { name: 'e2e-fake.png', mimeType: 'image/png', buffer: Buffer.from('this is plain text, not a picture') })
  await expect(page.getByRole('alert').filter({ hasText: 'Use a JPEG, PNG or WebP picture.' })).toBeVisible()
  await chooseFile(page, { name: 'e2e-anim.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a......') })
  await expect(page.getByRole('alert').filter({ hasText: 'Use a JPEG, PNG or WebP picture.' })).toBeVisible()
  const big = Buffer.concat([RED, Buffer.alloc(10 * 1024 * 1024)])
  await chooseFile(page, { name: 'e2e-big.png', mimeType: 'image/png', buffer: big })
  await expect(page.getByRole('alert').filter({ hasText: 'Pictures can be at most 10 MB.' })).toBeVisible()

  expect(await stored(me.id)).toEqual([])
  expect(await profilePath(me.id)).toBeNull()
})

test('anon cannot read, list or write the bucket; a member can only through a signed URL', async ({ page, request }) => {
  const me = await seedUser('member', 'av-anon')
  await signIn(page, me)
  await page.goto('/me')
  await chooseFile(page, { name: 'e2e-red.png', mimeType: 'image/png', buffer: RED })
  await expect(page.getByRole('status').filter({ hasText: 'Picture saved.' })).toBeVisible()
  const path = (await profilePath(me.id))!

  const base = process.env.E2E_SUPABASE_URL!
  const key = process.env.E2E_SUPABASE_ANON_KEY!
  const headers = { apikey: key, Authorization: `Bearer ${key}` }
  // The bucket is private: no public URL, and the authenticated URL needs a member token.
  expect((await request.get(`${base}/storage/v1/object/public/avatars/${path}`)).ok()).toBe(false)
  expect((await request.get(`${base}/storage/v1/object/avatars/${path}`, { headers })).ok()).toBe(false)
  expect((await request.get(`${base}/storage/v1/object/authenticated/avatars/${path}`, { headers })).ok()).toBe(false)
  // Anon cannot list the folder or sign a URL.
  const anon = await asUser()
  expect((await anon.storage.from('avatars').list(me.id)).data ?? []).toHaveLength(0)
  const signed = await anon.storage.from('avatars').createSignedUrl(path, 60)
  expect(signed.data?.signedUrl).toBeFalsy()
  // Anon cannot upload or delete.
  const up = await anon.storage.from('avatars').upload(`${me.id}/99999999-9999-4999-8999-999999999999.png`, BLUE, { contentType: 'image/png' })
  expect(up.error).toBeTruthy()
  await anon.storage.from('avatars').remove([path])
  expect(await stored(me.id)).toHaveLength(1)

  // A signed-in member can sign and fetch it.
  const member = await asUser(me.email, me.password)
  const ok = await member.storage.from('avatars').createSignedUrl(path, 60)
  expect(ok.data?.signedUrl).toBeTruthy()
  expect((await request.get(ok.data!.signedUrl)).ok()).toBe(true)
  // ... but cannot put a file in someone else's folder.
  const other = await seedUser('member', 'av-anon2')
  const bad = await member.storage.from('avatars').upload(`${other.id}/99999999-9999-4999-8999-999999999999.png`, BLUE, { contentType: 'image/png' })
  expect(bad.error).toBeTruthy()
  // ... or a type the bucket does not allow.
  const gif = await member.storage.from('avatars').upload(`${me.id}/88888888-8888-4888-8888-888888888888.gif`, Buffer.from('GIF89a'), { contentType: 'image/gif' })
  expect(gif.error).toBeTruthy()
})

test('Command can remove another member picture but not replace it', async ({ page }) => {
  const boss = await seedUser('command', 'av-cmd')
  const target = await seedUser('member', 'av-target')
  // The target's picture is put there the way the app does: object first, then the profile path.
  const path = `${target.id}/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png`
  expect((await admin().storage.from('avatars').upload(path, BLUE, { contentType: 'image/png' })).error).toBeNull()
  expect((await admin().from('profiles').update({ avatar_path: path }).eq('id', target.id)).error).toBeNull()

  await signIn(page, boss)
  await page.goto(`/roster/${encodeURIComponent(target.callsign)}`)
  await expect(page.locator('.odz-avatar--lg img')).toBeVisible()
  await expect(page.getByRole('button', { name: /Upload picture|Replace picture/ })).toHaveCount(0)
  await expect(page.getByLabel('Choose a picture')).toHaveCount(0)
  await page.getByRole('button', { name: 'Remove picture' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Picture removed.' })).toBeVisible()
  expect(await profilePath(target.id)).toBeNull()
  expect(await stored(target.id)).toEqual([])

  // And the API agrees: Command cannot point another member's profile at a path.
  const c = await asUser(boss.email, boss.password)
  const set = await c.rpc('set_own_avatar', { p_path: path })
  expect(set.error).toBeTruthy()
  expect(await profilePath(target.id)).toBeNull()
})

test('a plain member is offered no Remove button on someone else, and the API refuses', async ({ page }) => {
  const me = await seedUser('member', 'av-plain')
  const target = await seedUser('member', 'av-plain-t')
  const path = `${target.id}/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.png`
  await admin().storage.from('avatars').upload(path, BLUE, { contentType: 'image/png' })
  await admin().from('profiles').update({ avatar_path: path }).eq('id', target.id)
  await signIn(page, me)
  await page.goto(`/roster/${encodeURIComponent(target.callsign)}`)
  await expect(page.locator('.odz-avatar--lg img')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Remove picture' })).toHaveCount(0)
  const m = await asUser(me.email, me.password)
  expect((await m.rpc('clear_avatar', { p_profile: target.id })).error).toBeTruthy()
  expect((await m.storage.from('avatars').remove([path])).data ?? []).toHaveLength(0)
  expect(await stored(target.id)).toHaveLength(1)
})

test('soft removal deletes the member picture object and clears it from the roster', async ({ page }) => {
  const boss = await seedUser('admin', 'av-rm-admin')
  const target = await seedUser('member', 'av-rm-target')
  const path = `${target.id}/cccccccc-cccc-4ccc-8ccc-cccccccccccc.png`
  expect((await admin().storage.from('avatars').upload(path, BLUE, { contentType: 'image/png' })).error).toBeNull()
  await admin().from('profiles').update({ avatar_path: path }).eq('id', target.id)

  await signIn(page, boss)
  await page.goto(`/roster/${encodeURIComponent(target.callsign)}`)
  await page.getByLabel('Reason (required)').fill('e2e: avatar removal check')
  await page.getByRole('button', { name: 'Remove member' }).click()
  await page.getByRole('button', { name: `Confirm: remove ${target.callsign}` }).click()
  await expect(page).toHaveURL(/\/roster$/)

  await expect.poll(() => stored(target.id)).toEqual([])
  expect(await profilePath(target.id)).toBeNull()
  const queue = await admin().from('avatar_removals').select('path').eq('profile_id', target.id)
  expect(queue.data).toHaveLength(0)
})

test('the picture panel fits a 360px phone', async ({ page }) => {
  const me = await seedUser('member', 'av-360')
  await page.setViewportSize({ width: 360, height: 740 })
  await signIn(page, me)
  await page.goto('/me')
  await expect(page.getByRole('button', { name: 'Upload picture' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
})

test('a retired member can take their picture down but is offered no upload', async ({ page }) => {
  const me = await seedUser('member', 'av-ret')
  const path = `${me.id}/dddddddd-dddd-4ddd-8ddd-dddddddddddd.png`
  expect((await admin().storage.from('avatars').upload(path, BLUE, { contentType: 'image/png' })).error).toBeNull()
  await admin().from('profiles').update({ avatar_path: path }).eq('id', me.id)
  expect((await admin().from('profiles').update({ status: 'retired' }).eq('id', me.id)).error).toBeNull()

  await page.goto('/login')
  await page.getByLabel('Email').fill(me.email)
  await page.getByLabel('Password').fill(me.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/retired$/)
  await expect(page.locator('.odz-avatar--lg img')).toBeVisible()
  await expect(page.getByRole('button', { name: /Upload picture|Replace picture/ })).toHaveCount(0)
  await expect(page.getByLabel('Choose a picture')).toHaveCount(0)
  await page.getByRole('button', { name: 'Remove picture' }).click()
  await expect(page.locator('.odz-avatar--lg')).toHaveCount(0)
  await expect.poll(() => profilePath(me.id)).toBeNull()
  expect(await stored(me.id)).toEqual([])

  // The API still refuses an upload for a retired account.
  const c = await asUser(me.email, me.password)
  expect((await c.rpc('set_own_avatar', { p_path: `${me.id}/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee.png` })).error).toBeTruthy()
})
