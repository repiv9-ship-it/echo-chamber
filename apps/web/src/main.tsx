import { StrictMode, Suspense, lazy, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import '@fontsource-variable/geist';
import './theme.css';
import './styles.css';
import './design.css';
import { initSupabase } from './lib/supabase';
import { AuthProvider, useAuth, useWorkspace, WorkspaceProvider } from './lib/workspace';
import { ErrorBox, Loading, Toaster } from './components/ui';
import { Shell } from './components/Shell';
import { AuthPage, OnboardingPage, ResetPasswordPage } from './pages/Auth';
import { registerServiceWorker } from './lib/push';
import { applyLook, restoreLook } from './lib/theme';
import { TourProvider } from './components/Tour';

const Overview = lazy(() => import('./pages/Overview'));
const Infrastructure = lazy(() => import('./pages/Infrastructure'));
const RoomPage = lazy(() => import('./pages/Room'));
const Devices = lazy(() => import('./pages/Devices'));
const DevicePage = lazy(() => import('./pages/Device'));
const Setup = lazy(() => import('./pages/Setup'));
const Monitoring = lazy(() => import('./pages/Monitoring'));
const Incidents = lazy(() => import('./pages/Incidents'));
const Assistant = lazy(() => import('./pages/Assistant'));
const Reports = lazy(() => import('./pages/Reports'));
const TestPage = lazy(() => import('./pages/Test'));
const Settings = lazy(() => import('./pages/Settings'));
const AccessPage = lazy(() => import('./pages/Access').then(m => ({ default: m.AccessPage })));

restoreLook(); // before anything is drawn
// Service worker: receives critical-alert pushes (only on HTTPS or localhost).
void registerServiceWorker();

function Gate() {
  const { session, loading, recovering } = useAuth();
  if (loading) return <Loading />;
  if (recovering && session) return <ResetPasswordPage />;
  if (!session) return <AuthPage />;
  return <WorkspaceProvider key={session.user.id} session={session}><App /></WorkspaceProvider>;
}

function App() {
  const ws = useWorkspace();
  const { theme, palette, accent } = ws.profile?.preferences ?? {}, known = Boolean(ws.profile);
  useEffect(() => { if (known) applyLook({ theme, palette, accent }); }, [known, theme, palette, accent]);
  if (!ws.ready && !ws.error) return <Loading label="Loading workspace…" />;
  if (ws.error && !ws.org) return <div className="page"><ErrorBox error={ws.error} retry={() => location.reload()} /></div>;
  if (!ws.org) return <OnboardingPage />;
  return (
    <TourProvider><Suspense fallback={<Loading />}>
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Overview />} />
          <Route path="infrastructure" element={<Infrastructure />} />
          <Route path="rooms/:id" element={<RoomPage />} />
          <Route path="devices" element={<Devices />} />
          <Route path="devices/setup" element={<Setup key="new" />} />
          <Route path="devices/:id/setup" element={<Setup />} />
          <Route path="devices/:id" element={<DevicePage />} />
          <Route path="monitoring" element={<Monitoring />} />
          <Route path="incidents" element={<Incidents />} />
          <Route path="assistant" element={<Assistant />} />
          <Route path="access" element={<AccessPage />} />
          <Route path="reports" element={<Reports />} />
          <Route path="test" element={<TestPage />} />
          <Route path="settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense></TourProvider>
  );
}

const root = createRoot(document.getElementById('root')!);
initSupabase()
  .then(() => root.render(
    <StrictMode>
      <BrowserRouter>
        <AuthProvider><Gate /></AuthProvider>
        <Toaster />
      </BrowserRouter>
    </StrictMode>
  ))
  .catch(err => root.render(<div className="page" style={{ maxWidth: 640 }}><h1 style={{ marginBottom: 12 }}>Echo Chamber can't start</h1><ErrorBox error={err.message} retry={() => location.reload()} /></div>));
