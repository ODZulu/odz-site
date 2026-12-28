import { describe, expect, it } from 'vitest'
import { acceptsEntries, fitnessMessage, formatValue, goalPercent, membership, parseValue, toValueInput } from './fitness'

describe('formatValue', () => {
  it('formats each measure', () => {
    expect(formatValue('time', 545)).toBe('9:05')
    expect(formatValue('time', 4500)).toBe('75:00')
    expect(formatValue('distance', 12.5)).toBe('12.5 mi')
    expect(formatValue('reps', 40)).toBe('40 reps')
  })
})

describe('parseValue', () => {
  const v = (value: string, minutes = '') => ({ value, minutes })
  it('reads time from minutes and seconds', () => {
    expect(parseValue('time', v('5', '9'))).toBe(545)
    expect(parseValue('time', v('', '9'))).toBe(540)
    expect(parseValue('time', v('60', '1'))).toBeNull()
    expect(parseValue('time', v('', ''))).toBeNull()
  })
  it('takes decimals for distance only', () => {
    expect(parseValue('distance', v('3.25'))).toBe(3.25)
    expect(parseValue('distance', v('3.255'))).toBeNull()
    expect(parseValue('reps', v('3.5'))).toBeNull()
    expect(parseValue('count', v('0'))).toBeNull()
  })
  it('round-trips through the form', () => {
    expect(parseValue('time', toValueInput('time', 545))).toBe(545)
    expect(parseValue('distance', toValueInput('distance', 2.5))).toBe(2.5)
  })
})

describe('goalPercent', () => {
  it('counts up toward a highest-wins goal and caps at 100', () => {
    expect(goalPercent(15, 60, 'high')).toBe(25)
    expect(goalPercent(75, 60, 'high')).toBe(100)
    expect(goalPercent(undefined, 60, 'high')).toBe(0)
  })
  it('counts down toward a lowest-wins goal', () => {
    expect(goalPercent(600, 540, 'low')).toBe(90)
    expect(goalPercent(500, 540, 'low')).toBe(100)
  })
})

describe('acceptsEntries', () => {
  const event = { status: 'open' as const, opens_at: '2027-01-01T00:00:00Z', closes_at: '2027-01-31T00:00:00Z' }
  const inside = new Date('2027-01-15T00:00:00Z')
  it('needs an open challenge, an open event and the window', () => {
    expect(acceptsEntries({ status: 'open' }, event, inside)).toBe(true)
    expect(acceptsEntries({ status: 'closed' }, event, inside)).toBe(false)
    expect(acceptsEntries({ status: 'open' }, { ...event, status: 'closed' }, inside)).toBe(false)
    expect(acceptsEntries({ status: 'open' }, event, new Date('2027-02-01T00:00:00Z'))).toBe(false)
  })
})

describe('membership and messages', () => {
  it('tells joined, left and never joined apart', () => {
    const rows = [{ challenge_id: 'c', profile_id: 'p', left_at: null, keep_entries: false }]
    expect(membership(rows, 'c', 'p')).toBe('joined')
    expect(membership([{ ...rows[0], left_at: 'x' }], 'c', 'p')).toBe('left')
    expect(membership(rows, 'c', 'other')).toBe('none')
  })
  it('never shows raw database text', () => {
    expect(fitnessMessage({ message: 'not_joined' })).toBe('Join the challenge first.')
    expect(fitnessMessage({ message: 'relation does not exist' })).toBe('That change was refused.')
  })
})
