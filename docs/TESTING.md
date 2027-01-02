# Testing

Three tiers (ODZ - Development SOP). A ticket is Done only when Tier 1 and Tier 2 are green and Dax passes Tier 3.

| Tier | What | Where |
| ---- | ---- | ----- |
| 1 | Vitest unit tests, plus plain-SQL database tests | CI on every push |
| 2 | Playwright end-to-end (Pixel-class mobile + desktop Chromium) | CI on pull requests to `dev`; locally with Docker |
| 3 | Dax on a physical Android phone, installed PWA | By hand |

The repo is public. Every value in a test is obviously fake (`e2e-` emails on `example.invalid`, callsigns `E2E-...`, DOB 2000-01-01, phone numbers in the 555-01xx range). The helpers refuse to run against anything but a local stack.

## Tier 1

```
npm test
```

Database tests are plain SQL that run in one rolled-back transaction: `supabase/tests/*.test.sql`. Run them against the local stack (below), a branch database, or the dev project, never one holding real members. A failure raises an exception; success ends with a `ALL PASS` notice.

## Tier 2

### Path A (preferred): local Supabase stack

Needs Docker and the Supabase CLI.

```
supabase start -x studio,imgproxy,edge-runtime,logflare,vector,supavisor
eval "$(supabase status -o env)"          # bash; sets API_URL, ANON_KEY, SERVICE_ROLE_KEY
export E2E_SUPABASE_URL=$API_URL E2E_SUPABASE_ANON_KEY=$ANON_KEY E2E_SUPABASE_SERVICE_KEY=$SERVICE_ROLE_KEY
npm run test:e2e
```

`supabase start` builds the database from `supabase/migrations` in order, with the auth settings in `supabase/config.toml` (email confirmation off, minimum password 12). The keys it prints belong to the throwaway local stack. The service-role key is used only by the test helpers (`e2e/helpers/backend.ts`), which refuse any URL that is not `127.0.0.1` or `localhost`. The dev server is started with only the URL and the anon key, so the service-role key never reaches the client bundle.

CI does exactly this on pull requests to `dev` and on manual trigger (`.github/workflows/ci.yml`), with the keys masked.

Cleanup: every run removes the `e2e-` users (profiles and private rows cascade), their audit rows and the invites it made, then clears the failed-guess counters. Running the suite twice in a row is the proof.

### Path B (no Docker): UI-only suites

Without the `E2E_*` variables the backend suites skip themselves and the UI-only suite (`e2e/public.spec.ts`) runs against the dev server with no Supabase configured:

```
E2E_CHANNEL=chrome npm run test:e2e:ui     # uses the installed Chrome instead of downloading Chromium
```

There is no service-role fallback against the hosted dev project: the service-role key never goes on a developer machine (CLAUDE.md), so full flows need Path A or CI.

### Suites

* `e2e/public.spec.ts` (no backend): anonymous visitors are sent to login from every app route; no public page links to `/join` or says how people join; login offers password reset (MVA-200); the PWA manifest is served; no horizontal scroll at phone width.
* `e2e/invite-flow.spec.ts` (backend): valid invite to signup to setup to pending; unknown, used, expired and revoked codes show the identical error; pending and setup-incomplete accounts are redirected from app routes; approved members reach HQ; a wrong password gives the generic message.
* `e2e/api.spec.ts` (backend): anon cannot read `invites`, `member_private` and friends; `check_invite` is boolean only; a member reads only their own private row and cannot escalate; only approvers create invites and the code is server-generated.

* `e2e/admin.spec.ts` (backend): a member cannot reach `/admin`; Command sees invites, pending, members and audit but not tiers; Admin sees every section; an invite code is shown in full once and afterwards only its last four characters; approve_members cannot be stripped from its only tier; changing private-details access needs the typed word.

* `e2e/calendar.spec.ts` (backend): anonymous visitors get titles and times and no location, directions or description in any network response (and never touch the `events` table); a Recruit sees the listing but not the details; a Member sees location, directions and description; a script in a description renders inert; Command creates (with validation), edits and cancels an event.

* `e2e/directory.spec.ts` (backend): the roster lists approved members, is searchable and hides pending accounts; a member edits their own profile and a script in the bio stays inert; private details show only to the owner and Command; a member cannot rename themselves or change their tier through the API.

* `e2e/archive.spec.ts` (backend, needs the storage service): a Recruit gets nothing from minutes or documents; Command writes minutes with a file, a disguised executable is refused, a draft stays hidden until published, a script in the notes renders inert; stored files are unreachable without a signed link; document drafts stay hidden and ratifying a new version supersedes the old one.

* `e2e/hq.spec.ts` (backend): every HQ panel has an empty state and anon reads no traffic; Command posts traffic, a Member sees it pinned first as plain text and cannot post, archived posts disappear for members; RSVP answers update the readiness counts and a past event is closed.

* `e2e/removal.spec.ts` (backend): Admin removes a member from the roster page (reason required, separate confirm), private details are purged and the profile is marked removed; a removed member cannot sign in and an earlier session reads nothing; Command is not offered removal and the RPC refuses it, as it does anon and members; an Admin cannot remove themselves; authored traffic shows "Former member" after removal and after the permanent delete.

* `e2e/support.spec.ts` (backend): a Support invite leads to a callsign-only setup (no legal name, date of birth or emergency contact), approval keeps the Support tier, and the account has no capabilities and reads no event details, minutes, documents or private rows; Support reads Traffic but cannot post; Command moves a Support account to Member from Admin > Members with a required note (setup re-opens, the move is logged with actor and note); Command and Old Guard are barred from Support moves, direct tier updates across the line are refused, and a plain Member cannot call the RPC.

* `e2e/designations.spec.ts` (backend): Command assigns and revokes; an office seat is refused to a Member; two people hold PT Instructor and revoking the last one is refused and logged (MVA-370); the Vacant list and Command's inherited capabilities.

* `e2e/fitness.spec.ts` (backend, MVA-372): Command creates a challenge with a distance and a time event and a goal, two members join and log, the leaderboard orders them, goal progress shows, a Member has no manager controls or RPC access, 360px has no sideways scroll, and a void removes the result.

* `e2e/seat-caps.spec.ts` (backend): Command promotes until Old Guard is full, the next promotion is refused with "Old Guard is full: n/n" and nothing moves, the roster shows the counters and no vacancy, demoting frees the seat at once and the promotion then goes through; two simultaneous promotions into the last Command seat give exactly one success; Admin changes the caps from the Tiers screen (validated, logged with actor, old and new) and a plain Member is refused. The helpers open the caps to 99 whenever a Command account is seeded, so other suites are not limited by them.

* `e2e/retired.spec.ts` (backend): Command retires a Member from the roster page (reason optional) and the roster moves them to a separate Retired section; the retired member signs in to a limited home (`/retired`) with Traffic and notifications, is sent back from HQ, the roster, minutes, documents, designations and Admin, and the API returns no event details, minutes, documents or other members' private rows; retiring an Old Guard member lists their designations in the warning first, vacates them, frees the seat for a promotion at the cap, and returning to the full seat is refused until Command picks another tier; a plain Member is offered no retire action and the RPC refuses them.

* `e2e/reinstate.spec.ts` (backend): Admin removes a member then reinstates them from Admin > Members (a reason is required, with visible helper text, and a separate confirm step); the same password works again and the member lands on the setup form; the audit tab shows it; a removed Old Guard member returns as Member and the screen says the seat is not restored; Command and Members are refused by the RPC, as is an active account and a short reason.

* `e2e/password.spec.ts` (backend): a member changes their password on /me (current, new, confirm, with show/hide) and the three fields clear; a second session signed in earlier can no longer refresh, the old password fails and the new one works, and the audit row holds no secret; a wrong current password shows one generic message and changes nothing, and five wrong attempts turn the form off for the browser session; 11 characters, the same password and a mismatch are rejected before anything is sent, with the password-manager autocomplete hints; it works for Support and retired accounts, and a pending account never reaches it. Also checked at 360px.

* `e2e/avatars.spec.ts` (backend, needs the storage service) (MVA-212): a member uploads, replaces and removes their picture (cut to a 512px square, stored under their id, the old object deleted each time, the roster shows it through a signed URL); a wrong type (by content, not name) or a file over 10 MB shows a clear error (a 3 MB camera-sized picture is accepted and stored as a small 512px square) and stores nothing; anon cannot read (public, authenticated or signed), list, sign, upload or delete, and a member cannot write into another member's folder or store a GIF; Command can remove another member's picture but is offered no replace and the RPC refuses it, a plain member can do neither; soft removal deletes the stored object and clears the roster entry; a retired member can take their picture down (and is offered no upload); the panel fits 360px. Fixtures are generated in the test; no image is committed.

New tickets add their suites to `e2e/` and list them here.

## Failure artifacts

Screenshots, traces and the HTML report are written to `test-results/` and `playwright-report/` (gitignored) and uploaded as CI artifacts for 7 days. They contain fake data only.
