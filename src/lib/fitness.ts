/** Fitness center (MVA-372). The database decides who may do what and computes every ranking;
 * these helpers only format values, read the form and explain refusals. */

export type Metric = 'distance' | 'time' | 'reps' | 'count'
export type RankOrder = 'high' | 'low'
export type Scoring = 'sum' | 'best' | 'latest'

export type Challenge = {
  id: string
  name: string
  description: string | null
  starts_on: string
  ends_on: string
  status: 'draft' | 'open' | 'closed'
}

export type FitnessEvent = {
  id: string
  challenge_id: string
  name: string
  metric: Metric
  rank_order: RankOrder
  scoring: Scoring
  goal_value: number | null
  opens_at: string
  closes_at: string
  status: 'open' | 'closed'
}

export type Participant = { challenge_id: string; profile_id: string; left_at: string | null; keep_entries: boolean }

export type Entry = {
  id: string
  event_id: string
  profile_id: string
  value: number
  performed_on: string
  note: string | null
  voided_at: string | null
  void_reason: string | null
}

export type BoardRow = { place: number; profile_id: string; callsign: string | null; score: number; entries: number; last_on: string }
export type StandingRow = { place: number; profile_id: string; callsign: string | null; points: number; events_entered: number }
export type AuditRow = { id: string; action: string; entity: string; before: Record<string, unknown> | null; after: Record<string, unknown> | null; created_at: string }

export const METRIC_LABEL: Record<Metric, string> = { distance: 'Distance (mi)', time: 'Time (mm:ss)', reps: 'Reps', count: 'Count' }
export const RANK_LABEL: Record<RankOrder, string> = { high: 'Highest wins', low: 'Lowest wins' }
export const SCORING_LABEL: Record<Scoring, string> = { sum: 'Sum of entries', best: 'Best single entry', latest: 'Latest entry' }

/** Times are stored in seconds. */
export function formatValue(metric: Metric, value: number): string {
  if (metric === 'time') return `${Math.floor(value / 60)}:${String(Math.round(value % 60)).padStart(2, '0')}`
  if (metric === 'distance') return `${Number(value.toFixed(2))} mi`
  return `${value} ${metric === 'reps' ? 'reps' : 'count'}`
}

/** What was typed. Time uses `minutes` and `value` (seconds), so a phone's number pad is enough. */
export type ValueInput = { value: string; minutes: string }

export function parseValue(metric: Metric, { value, minutes }: ValueInput): number | null {
  if (metric === 'time') {
    if (!/^\d{0,4}$/.test(minutes) || !/^\d{0,2}$/.test(value) || Number(value) > 59) return null
    const total = Number(minutes) * 60 + Number(value)
    return total > 0 ? total : null
  }
  const pattern = metric === 'distance' ? /^(\d+(\.\d{1,2})?|\.\d{1,2})$/ : /^\d+$/
  const n = Number(value.trim())
  return pattern.test(value.trim()) && n > 0 && n <= 1_000_000 ? n : null
}

export function toValueInput(metric: Metric, value: number | null): ValueInput {
  if (value === null) return { value: '', minutes: '' }
  if (metric === 'time') return { minutes: String(Math.floor(value / 60)), value: String(value % 60) }
  return { minutes: '', value: String(value) }
}

/** Percent of a goal, capped at 100. When lowest wins, reaching the goal means getting down to it. */
export function goalPercent(score: number | undefined, goal: number, order: RankOrder): number {
  if (!score) return 0
  const ratio = order === 'low' ? goal / score : score / goal
  return Math.min(100, Math.floor(ratio * 100))
}

/** Whether to offer the log form. The database makes the same check when the entry arrives. */
export function acceptsEntries(c: Pick<Challenge, 'status'>, e: Pick<FitnessEvent, 'status' | 'opens_at' | 'closes_at'>, now: Date = new Date()): boolean {
  return c.status === 'open' && e.status === 'open' && now >= new Date(e.opens_at) && now < new Date(e.closes_at)
}

export type Membership = 'joined' | 'left' | 'none'

export function membership(participants: readonly Participant[], challengeId: string, profileId: string | undefined): Membership {
  const mine = participants.find((p) => p.challenge_id === challengeId && p.profile_id === profileId)
  if (!mine) return 'none'
  return mine.left_at ? 'left' : 'joined'
}

const MESSAGES: Record<string, string> = {
  invalid_value: 'Enter a number above zero. Only distance takes decimals (two places).',
  invalid_date: 'The date must be inside the challenge dates and not in the future.',
  invalid_name: 'Use a name of 1 to 80 characters.',
  invalid_dates: 'The end date cannot be before the start date.',
  invalid_window: 'The event must close after it opens.',
  invalid_reason: 'Give a reason of 3 to 300 characters.',
  no_events: 'Add at least one event before opening the challenge.',
  metric_locked: 'Results are already logged, so the measure cannot change.',
  not_open: 'This is not open for entries.',
  not_joined: 'Join the challenge first.',
  still_open: 'Entries can be corrected after the event closes. Void it instead.',
  voided: 'That entry was voided.',
  not_found: 'That was not found. Reload and try again.',
  'not allowed': 'You are not allowed to do that.',
}

export function fitnessMessage(error: { message?: string } | null | undefined): string {
  return MESSAGES[error?.message ?? ''] ?? 'That change was refused.'
}
