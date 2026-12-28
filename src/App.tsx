import type { ReactNode } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import { Gate } from './auth/Gate'
import { AppShell, GateLayout, PublicFrame } from './components'
import { useAuth } from './auth/AuthProvider'
import { homeFor } from './lib/access'
import Calendar from './pages/Calendar'
import EventEditPage from './pages/EventEditPage'
import EventPage from './pages/EventPage'
import AgendaPage from './pages/AgendaPage'
import AdminLayout from './pages/admin/AdminLayout'
import Audit from './pages/admin/Audit'
import Invites from './pages/admin/Invites'
import Members from './pages/admin/Members'
import PendingQueue from './pages/admin/Pending'
import Tiers from './pages/admin/Tiers'
import { Denied, Pending } from './pages/Holding'
import Designations from './pages/Designations'
import Fitness from './pages/Fitness'
import FitnessChallenge from './pages/FitnessChallenge'
import FitnessEventPage from './pages/FitnessEvent'
import DocumentDetail from './pages/DocumentDetail'
import DocumentEdit from './pages/DocumentEdit'
import Documents from './pages/Documents'
import ForgotPassword from './pages/ForgotPassword'
import Hq from './pages/Hq'
import Join from './pages/Join'
import Landing from './pages/Landing'
import Login from './pages/Login'
import Me from './pages/Me'
import ResetPassword from './pages/ResetPassword'
import RetiredHome from './pages/RetiredHome'
import NotificationSettings from './pages/NotificationSettings'
import Notifications from './pages/Notifications'
import Minutes from './pages/Minutes'
import MotionDetail from './pages/MotionDetail'
import Motions from './pages/Motions'
import Opportunities from './pages/Opportunities'
import Treasury from './pages/Treasury'
import MinutesDetail from './pages/MinutesDetail'
import MinutesEdit from './pages/MinutesEdit'
import Roster from './pages/Roster'
import RosterDetail from './pages/RosterDetail'
import Setup from './pages/Setup'
import Traffic from './pages/Traffic'

/** The calendar and the event page are public: signed-in members get the full shell, everyone else the public frame. */
function PublicOrShell({ children }: { children: ReactNode }) {
  const { access } = useAuth()
  if (access.loading) return null
  return homeFor(access) === '/hq' ? <AppShell>{children}</AppShell> : <PublicFrame>{children}</PublicFrame>
}

/**
 * `/join` is reachable only by an invite link and is linked from nowhere (MVA-199). Everything
 * in the app proper sits behind the access gate; unknown paths send signed-out visitors to login.
 */
export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/calendar" element={<PublicOrShell><Calendar /></PublicOrShell>} />
      <Route path="/events/new" element={<PublicOrShell><EventEditPage mode="new" /></PublicOrShell>} />
      <Route path="/events/:eventId" element={<PublicOrShell><EventPage /></PublicOrShell>} />
      <Route path="/events/:eventId/edit" element={<PublicOrShell><EventEditPage mode="edit" /></PublicOrShell>} />
      <Route path="/events/:eventId/duplicate" element={<PublicOrShell><EventEditPage mode="duplicate" /></PublicOrShell>} />
      <Route element={<GateLayout />}>
        <Route path="/login" element={<Login />} />
        <Route path="/join/:code?" element={<Join />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route element={<Gate page="setup" />}>
          <Route path="/setup" element={<Setup />} />
        </Route>
        <Route element={<Gate page="pending" />}>
          <Route path="/pending" element={<Pending />} />
        </Route>
        <Route element={<Gate page="denied" />}>
          <Route path="/denied" element={<Denied />} />
        </Route>
      </Route>
      {/* Retired accounts (MVA-238): their own home, plus Traffic and notifications shared with approved members. */}
      <Route element={<Gate page="retired" />}>
        <Route element={<AppShell />}>
          <Route path="/retired" element={<RetiredHome />} />
        </Route>
      </Route>
      <Route element={<Gate page="shared" />}>
        <Route element={<AppShell />}>
          <Route path="/notifications" element={<Notifications />} />
          <Route path="/settings/notifications" element={<NotificationSettings />} />
          <Route path="/traffic" element={<Traffic />} />
        </Route>
      </Route>
      <Route element={<Gate page="app" />}>
        <Route element={<AppShell />}>
          <Route path="/hq" element={<Hq />} />
          <Route path="/roster" element={<Roster />} />
          <Route path="/roster/:callsign" element={<RosterDetail />} />
          <Route path="/designations" element={<Designations />} />
          <Route path="/fitness" element={<Fitness />} />
          <Route path="/fitness/:challengeId" element={<FitnessChallenge />} />
          <Route path="/fitness/events/:eventId" element={<FitnessEventPage />} />
          <Route path="/motions" element={<Motions />} />
          <Route path="/opportunities" element={<Opportunities />} />
          <Route path="/motions/:id" element={<MotionDetail />} />
          <Route path="/agenda/:eventId" element={<AgendaPage />} />
          <Route path="/treasury" element={<Treasury />} />
          <Route path="/me" element={<Me />} />
          <Route path="/minutes" element={<Minutes />} />
          <Route path="/minutes/new" element={<MinutesEdit />} />
          <Route path="/minutes/:id" element={<MinutesDetail />} />
          <Route path="/minutes/:id/edit" element={<MinutesEdit />} />
          <Route path="/documents" element={<Documents />} />
          <Route path="/documents/new" element={<DocumentEdit />} />
          <Route path="/documents/edit/:id" element={<DocumentEdit />} />
          <Route path="/documents/:slug" element={<DocumentDetail />} />
          <Route path="/admin" element={<AdminLayout />}>
            <Route path="invites" element={<Invites />} />
            <Route path="pending" element={<PendingQueue />} />
            <Route path="members" element={<Members />} />
            <Route path="tiers" element={<Tiers />} />
            <Route path="audit" element={<Audit />} />
          </Route>
          <Route path="/members" element={<Navigate to="/roster" replace />} />
          <Route path="*" element={<h1 className="odz-title">Not found</h1>} />
        </Route>
      </Route>
    </Routes>
  )
}
