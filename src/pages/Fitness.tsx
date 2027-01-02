import { useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/AuthProvider'
import { Button, Chip, Panel } from '../components'
import { ChallengeForm } from '../components/FitnessForms'
import { membership, type Challenge, type Participant } from '../lib/fitness'
import { supabase } from '../lib/supabase'
import { formatPlainDate } from '../lib/time'
import { useLoad } from '../lib/useLoad'

const MINE = { joined: 'You are in', left: 'You left', none: 'Not joined' } as const

/** Fitness center (MVA-372): the challenges and where you stand with each. */
export default function Fitness() {
  const { can, session } = useAuth()
  const me = session?.user.id
  const [adding, setAdding] = useState(false)
  const list = useLoad(async () => {
    const [challenges, mine] = await Promise.all([
      supabase!.from('fitness_challenges').select('id,name,description,starts_on,ends_on,status').order('starts_on', { ascending: false }),
      supabase!.from('fitness_participants').select('challenge_id,profile_id,left_at,keep_entries').eq('profile_id', me!),
    ])
    if (challenges.error || mine.error) throw new Error('fitness')
    return { challenges: challenges.data as Challenge[], mine: mine.data as Participant[] }
  })

  return (
    <>
      <div className="odz-row" style={{ justifyContent: 'space-between', marginBottom: '1rem' }}>
        <h1 className="odz-title">Fitness</h1>
        {can('manage_fitness') && !adding && <Button onClick={() => setAdding(true)}>New challenge</Button>}
      </div>
      <p className="odz-muted" style={{ marginBottom: '1rem' }}>
        Joining is your choice. Results are self-reported and every member can see them.
      </p>
      {adding && (
        <ChallengeForm
          existing={null}
          onDone={() => {
            setAdding(false)
            void list.reload()
          }}
          onCancel={() => setAdding(false)}
        />
      )}
      <Panel title="Challenges">
        {list.loading ? (
          <p className="odz-muted" role="status">
            Loading
          </p>
        ) : list.failed ? (
          <p role="alert">Could not load the challenges.</p>
        ) : list.data!.challenges.length === 0 ? (
          <p className="odz-muted">No challenges yet.</p>
        ) : (
          <ul className="odz-stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {list.data!.challenges.map((c) => (
              <li key={c.id} className="odz-panel" style={{ padding: '0.75rem 1rem' }}>
                <div className="odz-row" style={{ justifyContent: 'space-between', gap: '0.5rem' }}>
                  <Link to={`/fitness/${c.id}`} style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center' }}>
                    {c.name}
                  </Link>
                  <Chip variant={c.status === 'open' ? 'pending' : 'plain'}>{c.status}</Chip>
                </div>
                <p className="odz-muted">
                  {formatPlainDate(c.starts_on)} to {formatPlainDate(c.ends_on)} · {MINE[membership(list.data!.mine, c.id, me)]}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  )
}
