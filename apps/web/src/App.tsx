import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Activity, BarChart3, Bell, CalendarDays, ChevronLeft, ChevronRight,
  CirclePlus, Clock3, Database, Film, LayoutDashboard, Link2,
  Menu, Search, Settings, Sparkles, X,
} from 'lucide-react';
import { api } from './api';
import { useUiStore } from './store';
import {
  ActivityPage, AnalyticsPage, CalendarPage, ConnectionsPage,
  ContentPage, GenerationPage, Overview, PromptsPage,
  PublicationsPage, SettingsPage,
} from './pages';

type Json = Record<string, unknown>;

interface SummaryResponse {
  kpis: Record<string, number>;
  upcoming: Json[];
  checkedAt: string;
}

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

function AppShell({ children }: { children: ReactNode }) {
  const { sidebarCollapsed, setSidebarCollapsed } = useUiStore();
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  useEffect(() => setMobileOpen(false), [location.pathname]);
  const health = useQuery({
    queryKey: ['health'],
    queryFn: () => api<Json>('/api/v1/health/ready'),
    refetchInterval: 30_000,
  });
  const title = navSections.flatMap((section) => section.items).find((item) => item.to === location.pathname)?.label ?? 'Control Room';

  return (
    <div className={sidebarCollapsed ? 'app-shell collapsed' : 'app-shell'}>
      {mobileOpen && <button className="drawer-backdrop" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
      <aside className={mobileOpen ? 'sidebar open' : 'sidebar'}>
        <div className="brand">
          <div className="brand-mark">C</div>
          {!sidebarCollapsed && <div><strong>COMICSLOP</strong><span>CONTROL ROOM</span></div>}
          <button className="icon-button mobile-close" onClick={() => setMobileOpen(false)} aria-label="Close"><X size={18} /></button>
        </div>
        <nav>
          {navSections.map((section) => (
            <div className="nav-section" key={section.label}>
              {!sidebarCollapsed && <div className="nav-label">{section.label}</div>}
              {section.items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.to === '/'} className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'} title={sidebarCollapsed ? item.label : undefined}>
                  <item.icon size={18} />
                  {!sidebarCollapsed && <span>{item.label}</span>}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <button className="collapse-button" onClick={() => setSidebarCollapsed(!sidebarCollapsed)} aria-label="Collapse sidebar">
          {sidebarCollapsed ? <ChevronRight size={16} /> : <><ChevronLeft size={16} /><span>Collapse</span></>}
        </button>
      </aside>
      <main>
        <header className="topbar">
          <button className="icon-button menu-button" onClick={() => setMobileOpen(true)} aria-label="Open navigation"><Menu size={20} /></button>
          <div className="page-name">{title}</div>
          <label className="global-search"><Search size={16} /><input placeholder="Search control room" /></label>
          <div className={health.data ? 'system-status' : 'system-status degraded'}>
            <span className="status-dot" />{health.data ? 'System operational' : 'Checking system'}
          </div>
          <button className="icon-button" aria-label="Notifications"><Bell size={18} /></button>
          <NavLink className="primary-button" to="/generation"><CirclePlus size={17} />Generate</NavLink>
        </header>
        <div className="content-area">{children}</div>
      </main>
    </div>
  );
}

export function App() {
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<Overview />} />
        <Route path="/content" element={<ContentPage />} />
        <Route path="/generation" element={<GenerationPage />} />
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
