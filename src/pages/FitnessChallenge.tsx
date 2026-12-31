import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { useAuth } from '../auth/AuthProvider'
import { Button, Chip, ConfirmAction, Panel, Table } from '../components'
import { ChallengeForm, EventForm } from '../components/FitnessForms'
import {
  fitnessMessage,
  formatValue,
  goalPercent,
  membership,
  RANK_LABEL,
  SCORING_LABEL,
  type AuditRow,
  type BoardRow,
  type Challenge,
  type FitnessEvent,
  type Participant,
  type StandingRow,
} from '../lib/fitness'
import { supabase } from '../lib/supabase'
import { formatPlainDate, formatStampPhoenix, formatWhen } from '../lib/time'
import { useLoad } from '../lib/useLoad'

/** One challenge: join or leave, its events with your progress, and the overall standings. */
export default function FitnessChallenge() {
  const { challengeId } = useParams()
  const { can, session } = useAuth()
  const me = session?.user.id
  const manager = can('manage_fitness')
  const [editing, setEditing] = useState<'challenge' | 'event' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [leaving, setLeaving] = useState(false)

  const page = useLoad(async () => {
    const [challenge, events, mine, standings] = await Promise.all([
      supabase!.from('fitness_challenges').select('id,name,description,starts_on,ends_on,status').eq('id', challengeId!).maybeSingle(),
      supabase!.from('fitness_events').select('*').eq('challenge_id', challengeId!).order('opens_at').order('name'),
      supabase!.from('fitness_participants').select('challenge_id,profile_id,left_at,keep_entries').eq('challenge_id', challengeId!).eq('profile_id', me!),
      supabase!.rpc('fitness_standings', { p_challenge: challengeId }),
    ])
    if (challenge.error || events.error || mine.error || standings.error || !challenge.data) throw new Error('challenge')
    // My score per event, for the goal bars.
    const scores: Record<string, number> = {}
    await Promise.all(
      (events.data as FitnessEvent[])
        .filter((e) => e.goal_value !== null)
        .map(async (e) => {
          const board = await supabase!.rpc('fitness_leaderboard', { p_event: e.id })
          if (board.error) throw new Error('board')
          const row = (board.data as BoardRow[]).find((r) => r.profile_id === me)
          if (row) scores[e.id] = row.score
        }),
    )
    return {
      challenge: challenge.data as Challenge,
      events: events.data as FitnessEvent[],
      mine: mine.data as Participant[],
      standings: standings.data as StandingRow[],
      scores,
    }
  }, [challengeId])

  if (page.loading) {
    return (
      <p className="odz-muted" role="status">
        Loading
      </p>
    )
  }
  if (!page.data) return <p role="alert">Could not load that challenge.</p>

  const { challenge, events, mine, standings, scores } = page.data
  const state = membership(mine, challenge.id, me)

  async function call(fn: string, args: Record<string, unknown>) {
    setError(null)
    const { error: err } = await supabase!.rpc(fn, args)
    if (err) return setError(fitnessMessage(err))
    setLeaving(false)
    await page.reload()
  }

  const done = () => {
    setEditing(null)
    void page.reload()
  }

  return (
    <>
      <p>
        <Link to="/fitness">All challenges</Link>
      </p>
      <div className="odz-row" style={{ justifyContent: 'space-between', margin: '0.5rem 0' }}>
        <h1 className="odz-title">{challenge.name}</h1>
        <Chip variant={challenge.status === 'open' ? 'pending' : 'plain'}>{challenge.status}</Chip>
      </div>
      <p className="odz-muted">
        {formatPlainDate(challenge.starts_on)} to {formatPlainDate(challenge.ends_on)}
      </p>
      {challenge.description && <p style={{ whiteSpace: 'pre-wrap' }}>{challenge.description}</p>}
      {error && (
        <p role="alert" style={{ color: 'var(--alert)' }}>
          {error}
        </p>
      )}

      <div className="odz-row" style={{ gap: '0.5rem', flexWrap: 'wrap', margin: '0.75rem 0' }}>
        {state !== 'joined' && challenge.status === 'open' && <Button onClick={() => void call('fitness_join', { p_challenge: challenge.id })}>Join challenge</Button>}
        {state === 'joined' && !leaving && (
          <Button variant="sec" onClick={() => setLeaving(true)}>
            Leave challenge
          </Button>
        )}
        {leaving && (
          <>
            <Button variant="sec" onClick={() => void call('fitness_leave', { p_challenge: challenge.id, p_keep: true })}>
              Leave and keep my results listed
            </Button>
            <Button variant="sec" onClick={() => void call('fitness_leave', { p_challenge: challenge.id, p_keep: false })}>
              Leave and hide my results
            </Button>
            <Button variant="ghost" onClick={() => setLeaving(false)}>
              Stay
            </Button>
          </>
        )}
        {manager && editing === null && (
          <>
            <Button variant="sec" onClick={() => setEditing('challenge')}>
              Edit challenge
            </Button>
            <Button variant="sec" onClick={() => setEditing('event')}>
              Add event
            </Button>
          </>
        )}
        {manager && challenge.status !== 'open' && (
          <ConfirmAction label="Open challenge" small={false} onConfirm={() => call('fitness_set_challenge_status', { p_id: challenge.id, p_status: 'open' })} />
        )}
        {manager && challenge.status === 'open' && (
          <ConfirmAction label="Close challenge" small={false} onConfirm={() => call('fitness_set_challenge_status', { p_id: challenge.id, p_status: 'closed' })} />
        )}
      </div>

      {editing === 'challenge' && <ChallengeForm existing={challenge} onDone={done} onCancel={() => setEditing(null)} />}
      {editing === 'event' && <EventForm challenge={challenge} existing={null} onDone={done} onCancel={() => setEditing(null)} />}

      <Panel title="Events">
        {events.length === 0 ? (
          <p className="odz-muted">No events yet.</p>
        ) : (
          <ul className="odz-stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {events.map((e) => {
              const percent = e.goal_value === null ? null : goalPercent(scores[e.id], e.goal_value, e.rank_order)
              return (
                <li key={e.id} className="odz-panel" style={{ padding: '0.75rem 1rem' }}>
                  <Link to={`/fitness/events/${e.id}`} style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
                    {e.name}
                  </Link>
                  <p className="odz-muted">
                    {SCORING_LABEL[e.scoring]}, {RANK_LABEL[e.rank_order].toLowerCase()} · {formatWhen(e.opens_at, e.closes_at)}
                    {e.status === 'closed' ? ' · Closed' : ''}
                  </p>
                  {e.goal_value !== null && percent !== null && (
                    <label style={{ display: 'block' }}>
                      Goal {formatValue(e.metric, e.goal_value)}: {percent}%
                      <progress max={100} value={percent} style={{ display: 'block', width: '100%' }} />
                    </label>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Panel>

      <Panel title="Overall standings">
        <p className="odz-muted">In each event first place earns one point per participant, each place down one fewer, no result none.</p>
        {standings.length === 0 ? (
          <p className="odz-muted">Nobody has joined yet.</p>
        ) : (
          <Table
            rows={standings}
            rowKey={(r) => r.profile_id}
            columns={[
              { header: 'Place', render: (r) => r.place },
              { header: 'Name', kind: 'cs', render: (r) => r.callsign ?? 'Unknown' },
              { header: 'Points', render: (r) => `${r.points} points` },
              { header: 'Events', render: (r) => `${r.events_entered} of ${events.length} events` },
            ]}
          />
        )}
      </Panel>

      {manager && <Audit />}
    </>
  )
}

/** Recent manager actions across the fitness center. Loaded on request. */
function Audit() {
  const [open, setOpen] = useState(false)
  return (
    <Panel
      title="Audit"
      action={
        <Button small variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Show'}
        </Button>
      }
    >
      {open ? <AuditRows /> : <p className="odz-muted">Changes, voids and corrections made with PT Instructor rights.</p>}
    </Panel>
  )
}

function AuditRows() {
  const rows = useLoad(async () => {
    const { data, error } = await supabase!.from('fitness_audit').select('id,actor,action,entity,before,after,created_at').order('created_at', { ascending: false }).limit(50)
    if (error) throw new Error('audit')
    const list = data as (AuditRow & { actor: string | null })[]
    const ids = [...new Set(list.flatMap((r) => [r.actor, r.after?.profile_id as string | undefined]).filter((v): v is string => !!v))]
    const names = await supabase!.from('profiles').select('id,callsign').in('id', ids)
    return { list, names: new Map((names.data ?? []).map((p) => [p.id as string, p.callsign as string])) }
  })
  if (rows.loading) return <p className="odz-muted" role="status">Loading</p>
  if (!rows.data) return <p role="alert">Could not load the audit log.</p>
  if (rows.data.list.length === 0) return <p className="odz-muted">Nothing recorded yet.</p>
  const { list, names } = rows.data
  return (
    <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
      {list.map((r) => {
        const after = r.after ?? {}
        const subject = r.entity === 'entry' ? `${names.get(after.profile_id as string) ?? 'Unknown'}'s result` : String(after.name ?? '')
        const change = r.action === 'corrected' ? ` (${String(r.before?.value)} to ${String(after.value)})` : r.action === 'voided' ? ` (${String(after.void_reason)})` : ''
        return (
          <li key={r.id}>
            {formatStampPhoenix(r.created_at)}: {(r.actor && names.get(r.actor)) || 'Unknown'} {r.action} {r.entity} {subject}
            {change}
          </li>
        )
      })}
    </ul>
  )
}
