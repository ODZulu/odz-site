import { useState } from 'react'
import { METRIC_LABEL, RANK_LABEL, SCORING_LABEL, fitnessMessage, parseValue, toValueInput, type Challenge, type FitnessEvent, type Metric, type RankOrder, type Scoring, type ValueInput } from '../lib/fitness'
import { supabase } from '../lib/supabase'
import { fromLocalInput, toLocalInput } from '../lib/time'
import { Button } from './Button'
import { Field } from './Field'
import { Panel } from './Panel'
import { Select } from './Select'
import { Textarea } from './Textarea'

const options = <K extends string>(labels: Record<K, string>) => (Object.keys(labels) as K[]).map((value) => ({ value, label: labels[value] }))

function Failed({ text }: { text: string | null }) {
  return text ? (
    <p role="alert" style={{ color: 'var(--alert)' }}>
      {text}
    </p>
  ) : null
}

function Actions({ label, busy, onSave, onCancel }: { label: string; busy: boolean; onSave: () => void; onCancel: () => void }) {
  return (
    <div className="odz-row">
      <Button variant="accent" disabled={busy} onClick={onSave}>
        {label}
      </Button>
      <Button variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  )
}

export function ChallengeForm({ existing, onDone, onCancel }: { existing: Challenge | null; onDone: () => void; onCancel: () => void }) {
  const [name, setName] = useState(existing?.name ?? '')
  const [description, setDescription] = useState(existing?.description ?? '')
  const [starts, setStarts] = useState(existing?.starts_on ?? '')
  const [ends, setEnds] = useState(existing?.ends_on ?? '')
  const [failed, setFailed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function save() {
    setFailed(null)
    setBusy(true)
    const { error } = await supabase!.rpc('fitness_save_challenge', {
      p_id: existing?.id ?? null,
      p_name: name,
      p_description: description,
      p_starts_on: starts || null,
      p_ends_on: ends || null,
    })
    setBusy(false)
    if (error) return setFailed(fitnessMessage(error))
    onDone()
  }

  return (
    <Panel title={existing ? 'Edit challenge' : 'New challenge'}>
      <div className="odz-stack">
        <Field label="Challenge name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <Textarea label="Description (optional)" value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
        <Field label="Start date" type="date" value={starts} onChange={(e) => setStarts(e.target.value)} />
        <Field label="End date" type="date" value={ends} onChange={(e) => setEnds(e.target.value)} />
        <Failed text={failed} />
        <Actions label={existing ? 'Save challenge' : 'Create challenge'} busy={busy} onSave={() => void save()} onCancel={onCancel} />
      </div>
    </Panel>
  )
}

export function EventForm({ challenge, existing, onDone, onCancel }: { challenge: Challenge; existing: FitnessEvent | null; onDone: () => void; onCancel: () => void }) {
  const [name, setName] = useState(existing?.name ?? '')
  const [metric, setMetric] = useState<Metric>(existing?.metric ?? 'distance')
  const [order, setOrder] = useState<RankOrder>(existing?.rank_order ?? 'high')
  const [scoring, setScoring] = useState<Scoring>(existing?.scoring ?? 'sum')
  const [goal, setGoal] = useState<ValueInput>(toValueInput(existing?.metric ?? 'distance', existing?.goal_value ?? null))
  const [opens, setOpens] = useState(existing ? toLocalInput(existing.opens_at) : `${challenge.starts_on}T00:00`)
  const [closes, setCloses] = useState(existing ? toLocalInput(existing.closes_at) : `${challenge.ends_on}T23:59`)
  const [failed, setFailed] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function save() {
    setFailed(null)
    const blank = !goal.value && !goal.minutes
    const target = blank ? null : parseValue(metric, goal)
    if (!blank && target === null) return setFailed(fitnessMessage({ message: 'invalid_value' }))
    setBusy(true)
    const { error } = await supabase!.rpc('fitness_save_event', {
      p_id: existing?.id ?? null,
      p_challenge: challenge.id,
      p_name: name,
      p_metric: metric,
      p_rank_order: order,
      p_scoring: scoring,
      p_goal: target,
      p_opens_at: fromLocalInput(opens),
      p_closes_at: fromLocalInput(closes),
    })
    setBusy(false)
    if (error) return setFailed(fitnessMessage(error))
    onDone()
  }

  return (
    <Panel title={existing ? 'Edit event' : 'Add an event'}>
      <div className="odz-stack">
        <Field label="Event name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <Select
          label="Measure"
          value={metric}
          options={options(METRIC_LABEL)}
          onChange={(e) => {
            const next = e.target.value as Metric
            setMetric(next)
            setGoal({ value: '', minutes: '' })
            if (next === 'time') {
              setOrder('low')
              setScoring('best')
            }
          }}
        />
        <Select label="Ranking" value={order} options={options(RANK_LABEL)} onChange={(e) => setOrder(e.target.value as RankOrder)} />
        <Select label="Scoring" value={scoring} options={options(SCORING_LABEL)} onChange={(e) => setScoring(e.target.value as Scoring)} />
        <ValueFields metric={metric} value={goal} onChange={setGoal} label="Goal (optional)" />
        <Field label="Opens (Phoenix time)" type="datetime-local" value={opens} onChange={(e) => setOpens(e.target.value)} />
        <Field label="Closes (Phoenix time)" type="datetime-local" value={closes} onChange={(e) => setCloses(e.target.value)} />
        <Failed text={failed} />
        <Actions label={existing ? 'Save event' : 'Add event'} busy={busy} onSave={() => void save()} onCancel={onCancel} />
      </div>
    </Panel>
  )
}

/** One number, or minutes and seconds for a time. */
export function ValueFields({ metric, value, onChange, label }: { metric: Metric; value: ValueInput; onChange: (v: ValueInput) => void; label: string }) {
  if (metric !== 'time') {
    return (
      <Field
        label={`${label}: ${METRIC_LABEL[metric]}`}
        inputMode={metric === 'distance' ? 'decimal' : 'numeric'}
        value={value.value}
        onChange={(e) => onChange({ ...value, value: e.target.value })}
      />
    )
  }
  return (
    <>
      <Field label={`${label}: minutes`} inputMode="numeric" value={value.minutes} onChange={(e) => onChange({ ...value, minutes: e.target.value })} />
      <Field label={`${label}: seconds`} inputMode="numeric" value={value.value} onChange={(e) => onChange({ ...value, value: e.target.value })} />
    </>
  )
}
