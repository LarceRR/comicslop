import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  CirclePlus,
  Database,
  Film,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { Alert, Button, Empty, Input, Popover, Skeleton } from 'antd';
import { ApiError, api } from './api';
import { useUiStore } from './store';
import {
  ActivityPage,
  AnalyticsPage,
  CalendarPage,
  ConnectionsPage,
  ContentPage,
  Overview,
  PromptsPage,
  PublicationsPage,
  SettingsPage,
} from './pages';
import { ProductionPage } from './ProductionPage';

type Json = Record<string, unknown>;
type Notification = Json & {
  id: string;
  title: string;
  description: string;
  read_at?: string | null;
  link?: string | null;
};

const navSections = [
  {
    label: 'WORK',
    items: [
      { to: '/', label: 'Overview', icon: LayoutDashboard },
      { to: '/content', label: 'Content', icon: Film },
      { to: '/generation', label: 'Generation', icon: Sparkles },
      { to: '/prompts', label: 'Prompts', icon: Database },
    ],
  },
  {
    label: 'CHANNELS',
    items: [
      { to: '/publications', label: 'Publications', icon: Bell },
      { to: '/calendar', label: 'Calendar', icon: CalendarDays },
      { to: '/connections', label: 'Connections', icon: Link2 },
    ],
  },
  {
    label: 'SYSTEM',
    items: [
      { to: '/analytics', label: 'Analytics', icon: BarChart3 },
      { to: '/activity', label: 'Activity', icon: Activity },
      { to: '/settings', label: 'Settings', icon: Settings },
    ],
  },
];

function LoginScreen() {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [errorText, setErrorText] = useState('');
  const login = useMutation({
    mutationFn: () =>
      api<{ authenticated: true }>('/api/v1/owner/session', {
        method: 'POST',
        body: JSON.stringify({ password }),
      }),
    onSuccess: async () => {
      setPassword('');
      setErrorText('');
      await queryClient.invalidateQueries({ queryKey: ['owner-session'] });
    },
    onError: (error) => setErrorText(error instanceof Error ? error.message : 'Unable to sign in'),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password) login.mutate();
  };
  return (
    <main className="login-screen">
      <form className="login-card" onSubmit={submit}>
        <div className="brand-mark">C</div>
        <span className="eyebrow">COMICSLOP · CONTROL ROOM</span>
        <h1>Welcome back.</h1>
        <p>Sign in with the owner password to control production and publishing.</p>
        <label>
          Owner password
          <Input.Password
            className="text-input"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {errorText && <Alert className="inline-error" type="error" showIcon message={errorText} />}
        <Button
          className="primary-button"
          htmlType="submit"
          disabled={!password || login.isPending}
        >
          {login.isPending ? 'Signing in…' : 'Sign in'}
        </Button>
        <small>
          Access is protected by the existing HttpOnly owner session. No password is stored in the
          browser.
        </small>
      </form>
    </main>
  );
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
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  useEffect(() => {
    const stream = new EventSource('/api/v1/events/stream');
    const events = [
      'generation.created',
      'generation.updated',
      'generation.completed',
      'generation.failed',
      'generation.qa_failed',
      'generation.awaiting_approval',
      'generation.pipeline_settings_updated',
      'publication.published',
      'publication.failed',
      'publication.unknown',
      'publication.needs_reauth',
      'publication.scheduled',
      'publication.reconciled',
      'social.connected',
      'social.disconnected',
      'social.needs_reauth',
      'prompt.updated',
      'prompt.version_created',
      'prompt.version_activated',
      'prompt.archived',
      'content.updated',
      'content.archived',
      'content.duplicated',
      'content.slide_added',
      'content.slide_removed',
      'content.slides_reordered',
      'publication.publish_now',
      'publication.queue_started',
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
  const searchResults = useQuery({
    queryKey: ['global-content-search', globalSearch.trim()],
    queryFn: () =>
      api<{ items: Json[] }>(
        '/api/v1/content?status=all&search=' +
          encodeURIComponent(globalSearch.trim()) +
          '&limit=5&offset=0',
      ),
    enabled: globalSearch.trim().length >= 2,
    staleTime: 15_000,
  });
  const markRead = useMutation({
    mutationFn: (id: string) =>
      api<Json>('/api/v1/notifications/' + id + '/read', { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });
  const logout = useMutation({
    mutationFn: () => api<Json>('/api/v1/owner/session', { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['owner-session'] });
    },
  });
  const unread = notifications.data?.filter((item) => !item.read_at).length ?? 0;
  const title =
    navSections.flatMap((section) => section.items).find((item) => item.to === location.pathname)
      ?.label ?? 'Control Room';
  const search = (event: FormEvent) => {
    event.preventDefault();
    if (!globalSearch.trim()) return;
    navigate('/content?search=' + encodeURIComponent(globalSearch.trim()));
  };
  const showSearchResults = globalSearch.trim().length >= 2;

  return (
    <div className={sidebarCollapsed ? 'app-shell collapsed' : 'app-shell'}>
      {mobileOpen && (
        <Button
          className="drawer-backdrop"
          aria-label="Close navigation"
          onClick={() => setMobileOpen(false)}
        />
      )}
      <aside className={mobileOpen ? 'sidebar open' : 'sidebar'}>
        <div className="brand">
          <div className="brand-mark">C</div>
          {!sidebarCollapsed && (
            <div>
              <strong>COMICSLOP</strong>
              <span>CONTROL ROOM</span>
            </div>
          )}
          <Button
            className="icon-button mobile-close"
            onClick={() => setMobileOpen(false)}
            aria-label="Close"
          >
            <X size={18} />
          </Button>
        </div>
        <nav>
          {navSections.map((section) => (
            <div className="nav-section" key={section.label}>
              {!sidebarCollapsed && <div className="nav-label">{section.label}</div>}
              {section.items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === '/'}
                  className={({ isActive }) => (isActive ? 'nav-item active' : 'nav-item')}
                  title={sidebarCollapsed ? item.label : undefined}
                >
                  <item.icon size={18} />
                  {!sidebarCollapsed && <span>{item.label}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="owner-indicator">
            <ShieldCheck size={15} />
            {!sidebarCollapsed && <span>Owner session active</span>}
          </div>
          <Button
            className="collapse-button"
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            aria-label="Collapse sidebar"
          >
            {sidebarCollapsed ? (
              <ChevronRight size={16} />
            ) : (
              <>
                <ChevronLeft size={16} />
                <span>Collapse</span>
              </>
            )}
          </Button>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <Button
            className="icon-button menu-button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation"
          >
            <Menu size={20} />
          </Button>
          <div className="page-name">{title}</div>
          <div className="global-search-wrap">
            <form className="global-search" onSubmit={search}>
              <Search size={16} />
              <Input
                variant="borderless"
                placeholder="Search content and captions"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                aria-label="Search content and captions"
                aria-expanded={showSearchResults}
                aria-controls="global-search-results"
              />
            </form>
            {showSearchResults && (
              <div id="global-search-results" className="global-search-results" role="listbox">
                {searchResults.isFetching ? (
                  <div className="global-search-empty">Searching…</div>
                ) : searchResults.isError ? (
                  <div className="global-search-empty">Search failed. Press Enter to open results.</div>
                ) : searchResults.data?.items.length ? (
                  searchResults.data.items.map((item) => {
                    const title = typeof item.title === 'string' ? item.title : 'Untitled content';
                    const caption = typeof item.caption === 'string' ? item.caption : '';
                    return (
                      <button
                        key={String(item.id)}
                        type="button"
                        className="global-search-result"
                        role="option"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() =>
                          navigate('/content?search=' + encodeURIComponent(globalSearch.trim()))
                        }
                      >
                        <strong>{title}</strong>
                        {caption && <span>{caption}</span>}
                      </button>
                    );
                  })
                ) : (
                  <div className="global-search-empty">No matching content or captions.</div>
                )}
              </div>
            )}
          </div>
          <div
            className={health.data?.status === 'ok' ? 'system-status' : 'system-status degraded'}
          >
            <span className="status-dot" />
            {health.data?.status === 'ok'
              ? 'System operational'
              : health.isLoading
                ? 'Checking system'
                : 'System degraded'}
          </div>
          <Popover
            placement="bottomRight"
            trigger="click"
            open={notificationsOpen}
            onOpenChange={setNotificationsOpen}
            title={
              <div className="panel-header">
                <h2>Notifications</h2>
                <Button
                  type="link"
                  onClick={() =>
                    void queryClient.invalidateQueries({ queryKey: ['notifications'] })
                  }
                >
                  Refresh
                </Button>
              </div>
            }
            content={
              <section className="notification-popover">
                {notifications.isLoading ? (
                  <Skeleton active paragraph={{ rows: 2 }} />
                ) : notifications.isError ? (
                  <Alert type="error" showIcon message="Could not load notifications." />
                ) : notifications.data?.length ? (
                  notifications.data.map((item) => (
                    <Button
                      type="text"
                      key={item.id}
                      className={item.read_at ? 'notification-item read' : 'notification-item'}
                      onClick={() => {
                        if (!item.read_at) markRead.mutate(item.id);
                        if (item.link) navigate(String(item.link));
                        setNotificationsOpen(false);
                      }}
                    >
                      <span className="notification-dot" />
                      <span>
                        <strong>{item.title}</strong>
                        <small>{item.description}</small>
                        <small>{new Date(String(item.created_at)).toLocaleString()}</small>
                      </span>
                    </Button>
                  ))
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No notifications yet." />
                )}
              </section>
            }
          >
            <Button
              className="icon-button notification-button"
              aria-label="Notifications"
              aria-expanded={notificationsOpen}
            >
              <Bell size={18} />
              {unread > 0 && (
                <span className="notification-count">{unread > 99 ? '99+' : unread}</span>
              )}
            </Button>
          </Popover>
          <Button
            className="icon-button"
            aria-label="Sign out"
            title="Sign out"
            onClick={() => logout.mutate()}
            disabled={logout.isPending}
          >
            <LogOut size={17} />
          </Button>
          <Button
            type="primary"
            className="primary-button"
            icon={<CirclePlus size={17} />}
            onClick={() => navigate('/generation')}
          >
            Generate
          </Button>
        </header>
        <div className="content-area">{children}</div>
      </main>
    </div>
  );
}

export function App() {
  const session = useQuery({
    queryKey: ['owner-session'],
    queryFn: () => api<{ authenticated: true; expiresAt: string }>('/api/v1/owner/session'),
    retry: false,
    staleTime: 30_000,
  });
  if (session.isLoading)
    return (
      <main className="boot-screen">
        <div className="brand-mark">C</div>
        <span>Connecting to Comicslop…</span>
      </main>
    );
  if (session.isError) {
    const isUnauthorized = session.error instanceof ApiError && session.error.status === 401;
    if (isUnauthorized) return <LoginScreen />;
    return (
      <main className="boot-screen">
        <div className="login-card">
          <AlertTriangle />
          <h1>Control room unavailable</h1>
          <p>
            {session.error instanceof Error
              ? session.error.message
              : 'The owner session could not be verified.'}
          </p>
          <Button className="primary-button" onClick={() => void session.refetch()}>
            Retry
          </Button>
        </div>
      </main>
    );
  }
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<Overview />} />
        <Route path="/content" element={<ContentPage />} />
        <Route path="/generation" element={<ProductionPage />} />
        <Route path="/prompts" element={<PromptsPage />} />
        <Route path="/publications" element={<PublicationsPage />} />
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/connections" element={<ConnectionsPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="/activity" element={<ActivityPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}
