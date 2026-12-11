import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity, AlertTriangle, BarChart3, Bell, CalendarDays, ChevronLeft, ChevronRight,
  CirclePlus, Database, Film, LayoutDashboard, Link2, LogOut, Menu,
  Search, Settings, ShieldCheck, Sparkles, X,
} from 'lucide-react';
import { ApiError, api } from './api';
import { useUiStore } from './store';
import {
  ActivityPage, AnalyticsPage, CalendarPage, ConnectionsPage,
  ContentPage, Overview, PromptsPage,
  PublicationsPage, SettingsPage,
} from './pages';
import { ProductionPage } from './ProductionPage';

type Json = Record<string, unknown>;
type Notification = Json & { id: string; title: string; description: string; read_at?: string | null; link?: string | null };

const navSections = [
  { label: 'WORK', items: [
    { to: '/', label: 'Overview', icon: LayoutDashboard },
    { to: '/content', label: 'Content', icon: Film },
    { to: '/generation', label: 'Generation', icon: Sparkles },
    { to: '/prompts', label: 'Prompts', icon: Database },
  ]},
  { label: 'CHANNELS', items: [
    { to: '/publications', label: 'Publications', icon: Bell },
    { to: '/calendar', label: 'Calendar', icon: CalendarDays },
    { to: '/connections', label: 'Connections', icon: Link2 },
  ]},
  { label: 'SYSTEM', items: [
    { to: '/analytics', label: 'Analytics', icon: BarChart3 },
    { to: '/activity', label: 'Activity', icon: Activity },
    { to: '/settings', label: 'Settings', icon: Settings },
  ]},
];

function LoginScreen() {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [errorText, setErrorText] = useState('');
  const login = useMutation({
    mutationFn: () => api<{ authenticated: true }>('/api/v1/owner/session', { method: 'POST', body: JSON.stringify({ password }) }),
    onSuccess: async () => {
      setPassword('');
      setErrorText('');
      await queryClient.invalidateQueries({ queryKey: ['owner-session'] });
    },
    onError: (error) => setErrorText(error instanceof Error ? error.message : 'Unable to sign in'),
  });
  const submit = (event: FormEvent) => { event.preventDefault(); if (password) login.mutate(); };
  return <main className="login-screen"><form className="login-card" onSubmit={submit}>
    <div className="brand-mark">C</div><span className="eyebrow">COMICSLOP · CONTROL ROOM</span>
    <h1>Welcome back.</h1><p>Sign in with the owner password to control production and publishing.</p>
    <label>Owner password<input className="text-input" type="password" autoComplete="current-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)}/></label>
    {errorText && <div className="inline-error">{errorText}</div>}
    <button className="primary-button" type="submit" disabled={!password || login.isPending}>{login.isPending ? 'Signing in…' : 'Sign in'}</button>
    <small>Access is protected by the existing HttpOnly owner session. No password is stored in the browser.</small>
  </form></main>;
}

function AppShell({ children }: { children: ReactNode }) {
  const { sidebarCollapsed, setSidebarCollapsed } = useUiStore();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  useEffect(() => setMobileOpen(false), [location.pathname]);
  useEffect(() => { window.scrollTo(0, 0); }, [location.pathname]);

  useEffect(() => {
    const stream = new EventSource('/api/v1/events/stream');
    const events = [
      'generation.created', 'generation.updated', 'generation.completed', 'generation.failed', 'generation.qa_failed', 'generation.awaiting_approval', 'generation.pipeline_settings_updated',
      'publication.published', 'publication.failed', 'publication.unknown', 'publication.needs_reauth',
      'publication.scheduled', 'publication.reconciled',
      'social.connected', 'social.disconnected', 'social.needs_reauth',
      'prompt.updated', 'prompt.version_created', 'prompt.version_activated', 'prompt.archived',
      'content.updated', 'content.archived', 'content.duplicated', 'content.slide_added', 'content.slide_removed', 'content.slides_reordered',
      'publication.publish_now', 'publication.queue_started',
    ];
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-activity'] });
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
      void queryClient.invalidateQueries({ queryKey: ['distributions'] });
      void queryClient.invalidateQueries({ queryKey: ['content'] });
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    };
    stream.onmessage = refresh;
    for (const eventName of events) stream.addEventListener(eventName, refresh);
    stream.onerror = () => undefined;
    return () => stream.close();
  }, [queryClient]);

  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => api<Json>('/api/v1/health/ready'),
    refetchInterval: 30_000,
    retry: false,
  });
  const notifications = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<Notification[]>('/api/v1/notifications?limit=30'),
    refetchInterval: 30_000,
  });
  const markRead = useMutation({
    mutationFn: (id: string) => api<Json>('/api/v1/notifications/' + id + '/read', { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const logout = useMutation({
    mutationFn: () => api<Json>('/api/v1/owner/session', { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['owner-session'] });
    },
  });
  const unread = notifications.data?.filter((item) => !item.read_at).length ?? 0;
  const title = navSections.flatMap((section) => section.items).find((item) => item.to === location.pathname)?.label ?? 'Control Room';
  const search = (event: FormEvent) => {
    event.preventDefault();
    if (!globalSearch.trim()) return;
    navigate('/content?search=' + encodeURIComponent(globalSearch.trim()));
  };

  return <div className={sidebarCollapsed ? 'app-shell collapsed' : 'app-shell'}>
    {mobileOpen && <button className="drawer-backdrop" aria-label="Close navigation" onClick={() => setMobileOpen(false)}/>}
    <aside className={mobileOpen ? 'sidebar open' : 'sidebar'}>
      <div className="brand"><div className="brand-mark">C</div>{!sidebarCollapsed && <div><strong>COMICSLOP</strong><span>CONTROL ROOM</span></div>}
        <button className="icon-button mobile-close" onClick={() => setMobileOpen(false)} aria-label="Close"><X size={18}/></button>
      </div>
      <nav>{navSections.map((section) => <div className="nav-section" key={section.label}>
        {!sidebarCollapsed && <div className="nav-label">{section.label}</div>}
        {section.items.map((item) => <NavLink key={item.to} to={item.to} end={item.to === '/'} className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'} title={sidebarCollapsed ? item.label : undefined}>
          <item.icon size={18}/>{!sidebarCollapsed && <span>{item.label}</span>}
        </NavLink>)}
      </div>)}</nav>
      <div className="sidebar-bottom"><div className="owner-indicator"><ShieldCheck size={15}/>{!sidebarCollapsed && <span>Owner session active</span>}</div>
        <button className="collapse-button" onClick={() => setSidebarCollapsed(!sidebarCollapsed)} aria-label="Collapse sidebar">{sidebarCollapsed ? <ChevronRight size={16}/> : <><ChevronLeft size={16}/><span>Collapse</span></>}</button>
      </div>
    </aside>
    <main>
      <header className="topbar">
        <button className="icon-button menu-button" onClick={() => setMobileOpen(true)} aria-label="Open navigation"><Menu size={20}/></button>
        <div className="page-name">{title}</div>
        <form className="global-search" onSubmit={search}><Search size={16}/><input placeholder="Search content and captions" value={globalSearch} onChange={(e) => setGlobalSearch(e.target.value)}/></form>
        <div className={health.data?.status === 'ok' ? 'system-status' : 'system-status degraded'}><span className="status-dot"/>{health.data?.status === 'ok' ? 'System operational' : health.isLoading ? 'Checking system' : 'System degraded'}</div>
        <div className="notification-anchor"><button className="icon-button notification-button" aria-label="Notifications" aria-expanded={notificationsOpen} onClick={() => setNotificationsOpen(!notificationsOpen)}><Bell size={18}/>{unread > 0 && <span className="notification-count">{unread > 99 ? '99+' : unread}</span>}</button>
          {notificationsOpen && <section className="notification-popover"><div className="panel-header"><h2>Notifications</h2><button className="text-link" onClick={() => void queryClient.invalidateQueries({ queryKey: ['notifications'] })}>Refresh</button></div>
            {notifications.isLoading ? <div className="skeleton-line"/> : notifications.isError ? <div className="popover-message">Could not load notifications.</div> : notifications.data?.length ? notifications.data.map((item) => <button key={item.id} className={item.read_at ? 'notification-item read' : 'notification-item'} onClick={() => { if (!item.read_at) markRead.mutate(item.id); if (item.link) navigate(String(item.link)); setNotificationsOpen(false); }}>
              <span className="notification-dot"/><span><strong>{item.title}</strong><small>{item.description}</small><small>{new Date(String(item.created_at)).toLocaleString()}</small></span>
            </button>) : <div className="popover-message">No notifications yet.</div>}
          </section>}
        </div>
        <button className="icon-button" aria-label="Sign out" title="Sign out" onClick={() => logout.mutate()} disabled={logout.isPending}><LogOut size={17}/></button>
        <NavLink className="primary-button" to="/generation"><CirclePlus size={17}/>Generate</NavLink>
      </header>
      <div className="content-area">{children}</div>
    </main>
  </div>;
}

export function App() {
  const session = useQuery({
    queryKey: ['owner-session'],
    queryFn: () => api<{ authenticated: true; expiresAt: string }>('/api/v1/owner/session'),
    retry: false,
    staleTime: 30_000,
  });
  if (session.isLoading) return <main className="boot-screen"><div className="brand-mark">C</div><span>Connecting to Comicslop…</span></main>;
  if (session.isError) {
    const isUnauthorized = session.error instanceof ApiError && session.error.status === 401;
    if (isUnauthorized) return <LoginScreen/>;
    return <main className="boot-screen"><div className="login-card"><AlertTriangle/><h1>Control room unavailable</h1><p>{session.error instanceof Error ? session.error.message : 'The owner session could not be verified.'}</p><button className="primary-button" onClick={() => void session.refetch()}>Retry</button></div></main>;
  }
  return <AppShell><Routes>
    <Route path="/" element={<Overview/>}/>
    <Route path="/content" element={<ContentPage/>}/>
    <Route path="/generation" element={<ProductionPage/>}/>
    <Route path="/prompts" element={<PromptsPage/>}/>
    <Route path="/publications" element={<PublicationsPage/>}/>
    <Route path="/calendar" element={<CalendarPage/>}/>
    <Route path="/connections" element={<ConnectionsPage/>}/>
    <Route path="/analytics" element={<AnalyticsPage/>}/>
    <Route path="/activity" element={<ActivityPage/>}/>
    <Route path="/settings" element={<SettingsPage/>}/>
    <Route path="*" element={<Navigate to="/" replace/>}/>
  </Routes></AppShell>;
}
