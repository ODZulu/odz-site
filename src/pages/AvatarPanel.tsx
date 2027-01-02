import { useRef, useState } from 'react'
import { Avatar, Button, Panel } from '../components'
import {
  AVATAR_ACCEPT,
  removeAvatar,
  resizeToSquare,
  saveAvatar,
  validateAvatarFile,
} from '../lib/avatar'
import { supabase } from '../lib/supabase'
import { avatarCache, useAvatarUrls } from '../lib/useAvatarUrls'

type Props = {
  profileId: string
  callsign: string
  avatarPath: string | null
  /** The owner uploads, replaces and removes. */
  isOwn: boolean
  /** edit_roster / Admin on someone else's page: remove only. */
  canRemoveOther: boolean
  /** A retired member's own picture: remove only, no upload or replace. */
  removeOwnOnly?: boolean
  onChange: () => void
}

/**
 * A member's picture. Owners choose a file (the Android picker offers camera and gallery), it is
 * checked and cut to a square before upload, and removal and replacement delete the old object.
 * Everything is also enforced by the database and the bucket; this panel only decides what to offer.
 */
export function AvatarPanel({ profileId, callsign, avatarPath, isOwn, canRemoveOther, removeOwnOnly = false, onChange }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [version, setVersion] = useState(0)
  const urls = useAvatarUrls([avatarPath], version)

  if (!isOwn && !canRemoveOther && !avatarPath) return null
  const canUpload = isOwn && !removeOwnOnly

  async function choose(file: File | undefined) {
    if (!file || !supabase) return
    setError(null)
    setNote(null)
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer())
    const check = validateAvatarFile(file, head)
    if (!check.ok) {
      setError(check.reason)
      return
    }
    setBusy(true)
    const image = await resizeToSquare(file)
    if (!image) {
      setBusy(false)
      setError('That picture could not be read.')
      return
    }
    const cache = avatarCache()!
    const res = await saveAvatar(supabase, cache, profileId, image, crypto.randomUUID())
    setBusy(false)
    if (!res.ok) {
      setError(res.reason)
      return
    }
    setNote(res.leftover ? 'Picture saved. The old file could not be deleted yet.' : 'Picture saved.')
    setVersion((v) => v + 1)
    onChange()
  }

  async function remove() {
    if (!supabase) return
    setError(null)
    setNote(null)
    setBusy(true)
    const res = await removeAvatar(supabase, avatarCache()!, profileId)
    setBusy(false)
    if (!res.ok) {
      setError(res.reason)
      return
    }
    setNote(res.leftover ? 'Picture removed. The stored file could not be deleted yet.' : 'Picture removed.')
    setVersion((v) => v + 1)
    onChange()
  }

  return (
    <Panel title="Picture">
      <div className="odz-avatar-row">
        <Avatar name={callsign} src={avatarPath ? urls.get(avatarPath) : null} large />
        <div className="odz-stack">
          {canUpload && (
            <>
              <input
                ref={input}
                type="file"
                accept={AVATAR_ACCEPT}
                aria-label="Choose a picture"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  void choose(f)
                }}
              />
              <p className="odz-muted">Optional. JPEG, PNG or WebP, up to 10 MB. It is cut to a small square before it is stored. Other members see it.</p>
            </>
          )}
          <div className="odz-row">
            {canUpload && (
              <Button type="button" disabled={busy} onClick={() => input.current?.click()}>
                {busy ? 'Working' : avatarPath ? 'Replace picture' : 'Upload picture'}
              </Button>
            )}
            {avatarPath && (isOwn || canRemoveOther) && (
              <Button type="button" variant="sec" disabled={busy} onClick={() => void remove()}>
                Remove picture
              </Button>
            )}
          </div>
          {error && (
            <p role="alert" style={{ color: 'var(--alert)' }}>
              {error}
            </p>
          )}
          {note && <p role="status">{note}</p>}
        </div>
      </div>
    </Panel>
  )
}
