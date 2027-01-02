import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { useAuth } from '../auth/AuthProvider'
import { Button, Chip, ConfirmAction, Field, Panel, Table } from '../components'
import { EventForm, ValueFields } from '../components/FitnessForms'
import {
  acceptsEntries,
  fitnessMessage,
  formatValue,
  membership,
  parseValue,
  RANK_LABEL,
  SCORING_LABEL,
  toValueInput,
  type BoardRow,
  type Challenge,
  type Entry,
  type FitnessEvent,
  type Participant,
  type ValueInput,
} from '../lib/fitness'
import { supabase } from '../lib/supabase'
import { dayKey, formatPlainDate, formatWhen } from '../lib/time'
import { useLoad } from '../lib/useLoad'

/** One competition event: the leaderboard, the log form and the entries you may change. */
export default function FitnessEventPage() {
  const { eventId } = useParams()
  const { can, session } = useAuth()
  const me = session?.user.id
  const manager = can('manage_fitness')
  const [editingEvent, setEditingEvent] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const page = useLoad(async () => {
    const event = await supabase!.from('fitness_events').select('*').eq('id', eventId!).maybeSingle()
    if (event.error || !event.data) throw new Error('event')
    const e = event.data as FitnessEvent
    const [challenge, board, entries, mine] = await Promise.all([
      supabase!.from('fitness_challenges').select('id,name,description,starts_on,ends_on,status').eq('id', e.challenge_id).single(),
      supabase!.rpc('fitness_leaderboard', { p_event: e.id }),
      supabase!.from('fitness_entries').select('id,event_id,profile_id,value,performed_on,note,voided_at,void_reason').eq('event_id', e.id).order('performed_on', { ascending: false }).order('created_at', { ascending: false }),
      supabase!.from('fitness_participants').select('challenge_id,profile_id,left_at,keep_entries').eq('challenge_id', e.challenge_id).eq('profile_id', me!),
    ])
    if (challenge.error || board.error || entries.error || mine.error) throw new Error('event')
    const rows = entries.data as Entry[]
    const names = await supabase!.from('profiles').select('id,callsign').in('id', [...new Set(rows.map((r) => r.profile_id))])
    return {
      event: e,
      challenge: challenge.data as Challenge,
      board: board.data as BoardRow[],
      entries: rows,
      mine: mine.data as Participant[],
      names: new Map((names.data ?? []).map((p) => [p.id as string, p.callsign as string])),
    }
  }, [eventId])

  if (page.loading) {
    return (
      <p className="odz-muted" role="status">
        Loading
      </p>
    )
  }
  if (!page.data) return <p role="alert">Could not load that event.</p>

  const { event, challenge, board, entries, mine, names } = page.data
  const open = acceptsEntries(challenge, event)
  const joined = membership(mine, challenge.id, me) === 'joined'
  const myEntries = entries.filter((r) => r.profile_id === me)

  async function call(fn: string, args: Record<string, unknown>) {
    setError(null)
    const { error: err } = await supabase!.rpc(fn, args)
    if (err) return setError(fitnessMessage(err))
    await page.reload()
  }

  const saved = () => {
    setEditing(null)
    void page.reload()
  }

  /** `own` rows offer edit and delete while open; manager rows offer void, and correct once closed. */
  const row = (r: Entry, own: boolean) => (
    <li key={r.id} className="odz-panel" style={{ padding: '0.75rem 1rem' }}>
      <p>
        {!own && `${names.get(r.profile_id) ?? 'Unknown'}: `}
        {formatValue(event.metric, r.value)} on {formatPlainDate(r.performed_on)}
      </p>
      {r.note && <p className="odz-muted">{r.note}</p>}
      {r.voided_at ? (
        <p className="odz-muted">Voided: {r.void_reason}</p>
      ) : editing === `${own}:${r.id}` ? (
        <EntryForm event={event} entry={r} onDone={saved} onCancel={() => setEditing(null)} />
      ) : (
        <div className="odz-row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
          {(own ? open : !open) && (
            <Button variant="sec" onClick={() => setEditing(`${own}:${r.id}`)}>
              {own ? 'Edit' : 'Correct'}
            </Button>
          )}
          {own && open && <ConfirmAction label="Delete" small={false} onConfirm={() => call('fitness_delete_entry', { p_entry: r.id })} />}
          {!own && manager && <VoidEntry onVoid={(reason) => call('fitness_void_entry', { p_entry: r.id, p_reason: reason })} />}
        </div>
      )}
    </li>
  )

  return (
    <>
      <p>
        <Link to={`/fitness/${challenge.id}`}>{challenge.name}</Link>
      </p>
      <div className="odz-row" style={{ justifyContent: 'space-between', margin: '0.5rem 0' }}>
        <h1 className="odz-title">{event.name}</h1>
        <Chip variant={open ? 'pending' : 'plain'}>{open ? 'Open' : 'Not taking entries'}</Chip>
      </div>
      <p className="odz-muted">
        {SCORING_LABEL[event.scoring]}, {RANK_LABEL[event.rank_order].toLowerCase()} · {formatWhen(event.opens_at, event.closes_at)}
        {event.goal_value !== null && ` · Goal ${formatValue(event.metric, event.goal_value)}`}
      </p>
      {error && (
        <p role="alert" style={{ color: 'var(--alert)' }}>
          {error}
        </p>
      )}
      {manager && (
        <div className="odz-row" style={{ gap: '0.5rem', flexWrap: 'wrap', margin: '0.75rem 0' }}>
          <Button variant="sec" onClick={() => setEditingEvent(true)}>
            Edit event
          </Button>
          <ConfirmAction
            label={event.status === 'open' ? 'Close event' : 'Reopen event'}
            small={false}
            onConfirm={() => call('fitness_set_event_status', { p_id: event.id, p_status: event.status === 'open' ? 'closed' : 'open' })}
          />
        </div>
      )}
      {editingEvent && (
        <EventForm
          challenge={challenge}
          existing={event}
          onDone={() => {
            setEditingEvent(false)
            void page.reload()
          }}
          onCancel={() => setEditingEvent(false)}
        />
      )}

      <Panel title="Leaderboard">
        {board.length === 0 ? (
          <p className="odz-muted">No results yet.</p>
        ) : (
          <Table
            rows={board}
            rowKey={(r) => r.profile_id}
            selectedKey={me}
            columns={[
              { header: 'Rank', render: (r) => r.place },
              { header: 'Name', kind: 'cs', render: (r) => r.callsign ?? 'Unknown' },
              { header: 'Result', render: (r) => formatValue(event.metric, r.score) },
              { header: 'Last entry', render: (r) => formatPlainDate(r.last_on) },
            ]}
          />
        )}
      </Panel>

      {open && (
        <Panel title="Log result">
          {joined ? (
            <EntryForm event={event} entry={null} onDone={() => void page.reload()} />
          ) : (
            <p className="odz-muted">
              <Link to={`/fitness/${challenge.id}`}>Join the challenge</Link> to log a result.
            </p>
          )}
        </Panel>
      )}

      {myEntries.length > 0 && (
        <Panel title="My entries">
          <ul className="odz-stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {myEntries.map((r) => row(r, true))}
          </ul>
        </Panel>
      )}

      {manager && entries.length > 0 && (
        <Panel title="All entries" action={<Chip variant="plain">PT INSTRUCTOR</Chip>}>
          <ul className="odz-stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {entries.map((r) => row(r, false))}
          </ul>
        </Panel>
      )}
    </>
  )
}

function VoidEntry({ onVoid }: { onVoid: (reason: string) => Promise<void> }) {
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  if (!asking) {
    return (
      <Button variant="sec" onClick={() => setAsking(true)}>
        Void
      </Button>
    )
  }
  return (
    <div className="odz-stack" style={{ width: '100%' }}>
      <Field label="Reason for voiding" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      <div className="odz-row">
        <Button variant="accent" disabled={reason.trim().length < 3} onClick={() => void onVoid(reason)}>
          Void entry
        </Button>
        <Button variant="ghost" onClick={() => setAsking(false)}>
          Cancel
        </Button>
      </div>
    </div>
  )
}

function EntryForm({ event, entry, onDone, onCancel }: { event: FitnessEvent; entry: Entry | null; onDone: () => void; onCancel?: () => void }) {
  const [value, setValue] = useState<ValueInput>(toValueInput(event.metric, entry?.value ?? null))
  const [date, setDate] = useState(entry?.performed_on ?? dayKey(new Date()))
  const [note, setNote] = useState(entry?.note ?? '')
  const [failed, setFailed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit() {
    setFailed(null)
    const parsed = parseValue(event.metric, value)
    if (parsed === null) return setFailed(fitnessMessage({ message: 'invalid_value' }))
    setBusy(true)
    const args = { p_value: parsed, p_performed_on: date || null, p_note: note }
    const { error } = entry
      ? await supabase!.rpc('fitness_update_entry', { p_entry: entry.id, ...args })
      : await supabase!.rpc('fitness_log_entry', { p_event: event.id, ...args })
    setBusy(false)
    if (error) return setFailed(fitnessMessage(error))
    if (!entry) {
      setValue({ value: '', minutes: '' })
      setNote('')
    }
    onDone()
  }

  return (
    <form
      className="odz-stack"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <ValueFields metric={event.metric} value={value} onChange={setValue} label="Result" />
      <Field label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      <Field label="Note (optional)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
      {failed && (
        <p role="alert" style={{ color: 'var(--alert)' }}>
          {failed}
        </p>
      )}
      <div className="odz-row">
        <Button type="submit" variant="accent" disabled={busy}>
          {entry ? 'Save entry' : 'Log result'}
        </Button>
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  )
}
