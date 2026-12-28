import { expect, test, type Page } from '@playwright/test'
import { admin, asUser, cleanup, hasBackend, resetInviteAttempts, seedUser, type SeededUser } from './helpers/backend'

test.skip(!hasBackend, 'needs a local Supabase stack (see docs/TESTING.md)')

test.beforeEach(async () => {
  await resetInviteAttempts()
})
test.afterEach(async () => {
  await admin().from('fitness_challenges').delete().like('name', 'E2E %')
  await cleanup()
})

async function signIn(page: Page, u: SeededUser) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(u.email)
  await page.getByLabel('Password').fill(u.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/hq$/)
}

async function signOut(page: Page) {
  await page.context().clearCookies()
  await page.evaluate(() => localStorage.clear())
}

const phoenixDay = (offsetDays: number) => new Date(Date.now() - 7 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10)

test('Command creates a challenge, two members log, the leaderboard orders them and a void removes a result', async ({ page }) => {
  const cmd = await seedUser('command', 'fit-cmd')
  const first = await seedUser('member', 'fit-first')
  const second = await seedUser('member', 'fit-second')
  const name = `E2E Fitness ${first.callsign}`

  await signIn(page, cmd)
  await page.goto('/fitness')
  await page.getByRole('button', { name: 'New challenge' }).click()
  await page.getByLabel('Challenge name').fill(name)
  await page.getByLabel('Start date').fill(phoenixDay(-2))
  await page.getByLabel('End date').fill(phoenixDay(20))
  await page.getByRole('button', { name: 'Create challenge' }).click()
  await page.getByRole('link', { name }).click()
  const challengeUrl = page.url()

  await page.getByRole('button', { name: 'Add event' }).click()
  await page.getByLabel('Event name').fill('E2E Ruck')
  await page.getByLabel('Goal (optional): Distance (mi)').fill('20')
  await page.getByRole('button', { name: 'Add event' }).last().click()
  await expect(page.getByRole('link', { name: 'E2E Ruck' })).toBeVisible()

  await page.getByRole('button', { name: 'Add event' }).click()
  await page.getByLabel('Event name').fill('E2E Run')
  await page.getByLabel('Measure').selectOption('time')
  await page.getByRole('button', { name: 'Add event' }).last().click()
  await expect(page.getByRole('link', { name: 'E2E Run' })).toBeVisible()

  await page.getByRole('button', { name: 'Open challenge' }).click()
  await page.getByRole('button', { name: 'Confirm open challenge' }).click()
  await expect(page.getByRole('button', { name: 'Close challenge' })).toBeVisible()
  await signOut(page)

  for (const [user, miles] of [[first, '5'], [second, '12.5']] as const) {
    await signIn(page, user)
    await page.goto(challengeUrl)
    await page.getByRole('button', { name: 'Join challenge' }).click()
    await expect(page.getByRole('button', { name: 'Leave challenge' })).toBeVisible()
    await page.getByRole('link', { name: 'E2E Ruck' }).click()
    await page.getByLabel('Result: Distance (mi)').fill(miles)
    await page.getByRole('button', { name: 'Log result' }).click()
    await expect(page.getByRole('heading', { name: 'My entries' })).toBeVisible()
    await signOut(page)
  }

  await signIn(page, first)
  await page.goto(challengeUrl)
  await expect(page.getByText('Goal 20 mi: 25%')).toBeVisible()
  await page.getByRole('link', { name: 'E2E Ruck' }).click()
  const board = page.locator('table tbody tr')
  await expect(board).toHaveCount(2)
  await expect(board.first()).toContainText(second.callsign)
  await expect(board.last()).toContainText(first.callsign)
  const eventUrl = page.url()
  // A member is offered no manager controls, and nothing scrolls sideways at phone width.
  await expect(page.getByRole('button', { name: 'Void' })).toHaveCount(0)
  await page.setViewportSize({ width: 360, height: 740 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  const asFirst = await asUser(first.email, first.password)
  const refused = await asFirst.rpc('fitness_save_challenge', { p_id: null, p_name: 'E2E nope', p_description: null, p_starts_on: phoenixDay(0), p_ends_on: phoenixDay(1) })
  expect(refused.error?.message).toBe('not allowed')
  await signOut(page)

  await signIn(page, cmd)
  await page.goto(eventUrl)
  await page.locator('li').filter({ hasText: `${second.callsign}:` }).getByRole('button', { name: 'Void' }).click()
  await page.getByLabel('Reason for voiding').fill('E2E duplicate')
  await page.getByRole('button', { name: 'Void entry' }).click()
  await expect(page.getByText('Voided: E2E duplicate')).toBeVisible()
  await expect(board).toHaveCount(1)
  await expect(board.first()).toContainText(first.callsign)
})
