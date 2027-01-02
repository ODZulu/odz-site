/** Designations (MVA-220): duty roles layered on top of the rank ladder. The database enforces
 * eligibility, the holder rules and who may assign or revoke; these helpers format what the screens
 * show and filter the roster. */

export type Designation = {
  id: string
  name: string
  description: string
  capability_key: string
  office_seat: boolean
  /** null means no limit. */
  max_holders: number | null
}

export type MemberDesignation = { profile_id: string; designation_id: string }

/** Designation names a profile holds, most senior catalog order first. */
export function designationNamesFor(
  profileId: string,
  assignments: readonly MemberDesignation[],
  catalog: readonly Designation[],
): string[] {
  const held = new Set(assignments.filter((a) => a.profile_id === profileId).map((a) => a.designation_id))
  return catalog.filter((d) => held.has(d.id)).map((d) => d.name)
}

/** Keeps only members holding the given designation id; null or '' keeps everyone. */
export function filterByDesignation<T extends { id: string }>(
  members: readonly T[],
  assignments: readonly MemberDesignation[],
  designationId: string | null,
): T[] {
  if (!designationId) return [...members]
  const holders = new Set(assignments.filter((a) => a.designation_id === designationId).map((a) => a.profile_id))
  return members.filter((m) => holders.has(m.id))
}

export const isVacant = (holderCount: number): boolean => holderCount === 0

/** Designations a profile does not already hold, for an "assign" picker. */
export function assignableTo(profileId: string, assignments: readonly MemberDesignation[], catalog: readonly Designation[]): Designation[] {
  const held = new Set(assignments.filter((a) => a.profile_id === profileId).map((a) => a.designation_id))
  return catalog.filter((d) => !held.has(d.id))
}

/** "2", or "1/3" when the designation has a cap. */
export const holderLabel = (count: number, max: number | null): string => (max === null ? String(count) : `${count}/${max}`)

const LAST_HOLDER = /last_holder: (.+)/

/** Text for the database's refusal to leave a designation with no holder; null for other errors. */
export function lastHolderMessage(message: string): string | null {
  const names = LAST_HOLDER.exec(message)?.[1]
  return names ? `${names} must keep at least one holder. Assign a replacement first.` : null
}

type Rpc = { rpc: (fn: string, args: Record<string, string | string[]>) => PromiseLike<unknown> }

/** The refused statement rolled back, so the attempt is logged by a second call. The database
 * writes only what it can confirm; a failure here changes nothing for the person on screen. */
export async function logLastHolderRefusal(client: Rpc, error: { message?: string }, profileId: string) {
  const names = LAST_HOLDER.exec(error.message ?? '')?.[1]
  if (!names) return
  await client.rpc('log_designation_refusal', { p_profile: profileId, p_names: names.split(', ') })
}
