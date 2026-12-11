import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Clock3, Image, Play, RefreshCw, RotateCcw } from 'lucide-react';
import { api } from './api';

type Json = Record<string, unknown>;
const list = (value: unknown): Json[] => Array.isArray(value) ? value as Json[] : [];

function PageHeader({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <div className="page-header"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{action}</div>;
}

function ErrorState({ error }: { error: unknown }) {
  return <div className="error-state"><AlertTriangle size={20} /><div><strong>Unable to load data</strong><span>{error instanceof Error ? error.message : 'Unexpected API error'}</span></div></div>;
}

function EmptyState({ title, description }: { title: string; description: string }) {
  return <div className="empty-state"><Clock3 size={24} /><strong>{title}</strong><span>{description}</span></div>;
}

export function Overview() {
  const summary = useQuery({
    queryKey: ['dashboard-summary'],
    queryFn: () => api<{ kpis: Record<string, number>; upcoming: Json[]; checkedAt: string }>('/api/v1/dashboard/summary'),
    refetchInterval: 15_000,
  });
  const activity = useQuery({
    queryKey: ['dashboard-activity'],
    queryFn: () => api<Json[]>('/api/v1/dashboard/activity?limit=12'),
  });
  const health = useQuery({
    queryKey: ['dashboard-health'],
    queryFn: () => api<Json>('/api/v1/dashboard/health'),
  });
  if (summary.isLoading) return <div className="skeleton-grid">{[1,2,3,4,5,6].map((n) => <div className="skeleton-card" key={n} />)}</div>;
  if (summary.isError) return <ErrorState error={summary.error} />;
  if (!summary.data) return <EmptyState title="Dashboard unavailable" description="No summary data was returned." />;
  const kpiLabels: Record<string, string> = {
    totalContent: 'Total content', generatedToday: 'Generated today', activeGenerations: 'Active generations',
    readyToPublish: 'Ready to publish', scheduledPosts: 'Scheduled posts', published: 'Published', failedDeliveries: 'Failed deliveries',
  };
  return <>
    <PageHeader title="Dashboard" description={new Date().toLocaleDateString(undefined, { weekday:'long', year:'numeric', month:'long', day:'numeric' })} />
    <section className="kpi-grid">
      {Object.entries(summary.data.kpis).map(([key, value]) => (
        <div className="stat-card" key={key}><span>{kpiLabels[key] ?? key}</span><strong>{value}</strong></div>
      ))}
    </section>
    <section className="dashboard-grid">
      <div className="panel"><div className="panel-header"><h2>Upcoming publications</h2></div>
        {summary.data.upcoming.length ? <div className="compact-list">{summary.data.upcoming.map((item) => (
          <div className="compact-row" key={String(item.id)}><div className="platform-icon">{String(item.provider).slice(0,2).toUpperCase()}</div><div><strong>{String(item.title)}</strong><span>{String(item.provider)} · {item.scheduled_at ? new Date(String(item.scheduled_at)).toLocaleString() : 'Queued'}</span></div><StatusBadge status={String(item.status)} /></div>
        ))}</div> : <EmptyState title="Nothing scheduled" description="Schedule a ready delivery to see it here." />}
      </div>
      <div className="panel"><div className="panel-header"><h2>Recent activity</h2></div>
        {activity.data?.length ? <div className="timeline">{activity.data.map((item) => (
          <div className="timeline-item" key={String(item.id)}><span className="timeline-dot" /><div><strong>{String(item.event_type)}</strong><span>{item.created_at ? new Date(String(item.created_at)).toLocaleString() : ''}</span></div></div>
        ))}</div> : <EmptyState title="No activity" description="System events will appear here." />}
      </div>
      <div className="panel health-panel"><div className="panel-header"><h2>System health</h2></div>
        {health.isLoading ? <div className="skeleton-line" /> : health.isError ? <ErrorState error={health.error} /> : (
          <><HealthRow label="Backend" value={(health.data?.status as string) ?? 'unknown'} />
          <HealthRow label="Database" value={String((health.data?.checks as Json | undefined)?.database ?? 'unknown')} />
          <HealthRow label="Redis" value={String((health.data?.checks as Json | undefined)?.redis ?? 'unknown')} />
          <HealthRow label="Outbox" value={`${String((health.data?.workers as Json | undefined)?.pendingOutbox ?? 0)} pending`} /></>
        )}
      </div>
    </section>
  </>;
}

function StatusBadge({ status }: { status: string }) {
  const kind = ['ready','published','ok','connected','completed','active','success'].includes(status) ? 'success'
    : ['failed','error','degraded','needs_reauth','cancelled'].includes(status) ? 'error'
    : 'neutral';
  return <span className={`status-badge ${kind}`}><span />{status.replaceAll('_',' ')}</span>;
}

function HealthRow({ label, value }: { label: string; value: string }) {
  const ok = ['ok','idle','active'].includes(value);
  return <div className="health-row"><span>{label}</span><strong className={ok ? 'healthy' : 'unhealthy'}>{ok ? <Check size={14}/> : <AlertTriangle size={14}/>} {value}</strong></div>;
}

export function ContentPage() {
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const queryClient = useQueryClient();
  const content = useQuery({
    queryKey: ['content', status, search],
    queryFn: () => api<{items: Json[]}>(`/api/v1/content?status=${encodeURIComponent(status)}&search=${encodeURIComponent(search)}&limit=50`),
  });
  const archive = useMutation({
    mutationFn: (id: string) => api<Json>(`/api/v1/content/${id}/archive`, { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['content'] }),
  });
  const duplicate = useMutation({
    mutationFn: (id: string) => api<Json>(`/api/v1/content/${id}/duplicate`, { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['content'] }),
  });
  return <>
    <PageHeader title="Content" description="Production library and published material" />
    <div className="filter-bar"><div className="tabs">{['all','draft','ready','published','failed','archived'].map((tab) => <button className={status===tab?'selected':''} onClick={() => setStatus(tab)} key={tab}>{tab}</button>)}</div><input className="text-input" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search content" /></div>
    {content.isLoading ? <div className="card-grid"><div className="skeleton-card"/><div className="skeleton-card"/></div> : content.isError ? <ErrorState error={content.error} /> :
      content.data?.items.length ? <div className="card-grid">{content.data.items.map((item) => (
        <article className="content-card" key={String(item.id)}><div className="content-cover"><Image size={24}/><span>{item.slide_count ? `${String(item.slide_count)} slides` : 'No slides'}</span></div><div className="content-card-body"><div className="card-title-row"><strong>{String(item.title)}</strong><StatusBadge status={String(item.status)} /></div><p>{String(item.caption || 'No caption')}</p><div className="card-actions"><button className="secondary-button" disabled={duplicate.isPending} onClick={() => duplicate.mutate(String(item.id))}>Duplicate</button><button className="danger-button" disabled={archive.isPending} onClick={() => archive.mutate(String(item.id))}>Archive</button></div></div></article>
      ))}</div> : <EmptyState title="No content found" description="Generated and imported materials will appear here." />}
  </>;
}

export function GenerationPage() {
  const [brief, setBrief] = useState('');
  const queryClient = useQueryClient();
  const runs = useQuery({
    queryKey: ['runs'],
    queryFn: () => api<Json[]>('/api/v1/production/runs?limit=50'),
    refetchInterval: 10_000,
  });
  const create = useMutation({
    mutationFn: () => api<Json>('/api/v1/production/runs', {
      method: 'POST',
      headers: { 'Idempotency-Key': `crm-${crypto.randomUUID()}` },
      body: JSON.stringify({ brief }),
    }),
    onSuccess: () => { setBrief(''); void queryClient.invalidateQueries({ queryKey: ['runs'] }); },
  });
  return <>
    <PageHeader title="Generation" description="Create and monitor production runs" />
    <div className="panel create-panel"><textarea className="text-input" value={brief} onChange={(event) => setBrief(event.target.value)} placeholder="Describe the comic, characters, tone and target language..." /><button className="primary-button" disabled={brief.trim().length < 10 || create.isPending} onClick={() => create.mutate()}><Play size={16}/>{create.isPending?'Starting...':'Create generation'}</button></div>
    {create.isError && <ErrorState error={create.error}/>}
    {runs.isLoading ? <div className="skeleton-table"/> : runs.isError ? <ErrorState error={runs.error}/> :
      list(runs.data).length ? <div className="data-table"><table><thead><tr><th>Run</th><th>Brief</th><th>Stage</th><th>Status</th><th>Started</th></tr></thead><tbody>{list(runs.data).map((run) => <tr key={String(run.id)}><td><code>{String(run.id).slice(0,8)}</code></td><td>{String(run.brief).slice(0,90)}</td><td>{String(run.currentStage ?? run.current_stage)}</td><td><StatusBadge status={String(run.status)}/></td><td>{run.createdAt ? new Date(String(run.createdAt)).toLocaleString() : '—'}</td></tr>)}</tbody></table></div> :
      <EmptyState title="No generation runs" description="Create the first production run above." />}
  </>;
}

export function PromptsPage() {
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Story generation');
  const [promptText, setPromptText] = useState('');
  const queryClient = useQueryClient();
  const prompts = useQuery({ queryKey:['prompts'], queryFn: () => api<Json[]>('/api/v1/prompts') });
  const create = useMutation({
    mutationFn: () => api<Json>('/api/v1/prompts', { method:'POST', body:JSON.stringify({ name, category, promptText }) }),
    onSuccess: () => { setName(''); setPromptText(''); void queryClient.invalidateQueries({queryKey:['prompts']}); },
  });
  return <>
    <PageHeader title="Prompts" description="Prompt templates and versions" />
    <div className="prompt-layout"><div className="panel prompt-editor"><h2>New prompt</h2><input className="text-input" value={name} onChange={(e)=>setName(e.target.value)} placeholder="Prompt name"/><select className="text-input" value={category} onChange={(e)=>setCategory(e.target.value)}>{['Story generation','Story critique','Story revision','Image generation','Character description','Quality control','Caption generation','Custom'].map((v)=><option key={v}>{v}</option>)}</select><textarea className="text-input prompt-text" value={promptText} onChange={(e)=>setPromptText(e.target.value)} placeholder="Use variables such as {{topic}} and {{style}}"/><button className="primary-button" disabled={!name||!promptText||create.isPending} onClick={()=>create.mutate()}>{create.isPending?'Saving...':'Create prompt'}</button></div>
    <div className="panel"><div className="panel-header"><h2>Library</h2></div>{prompts.isLoading?<div className="skeleton-line"/>:prompts.isError?<ErrorState error={prompts.error}/>:list(prompts.data).length?<div className="compact-list">{list(prompts.data).map((prompt)=><div className="compact-row" key={String(prompt.id)}><div><strong>{String(prompt.name)}</strong><span>{String(prompt.category)} · v{String(prompt.active_version_id?'active':'draft')}</span></div><StatusBadge status={String(prompt.status)}/></div>)}</div>:<EmptyState title="No prompts" description="Create the first prompt template."/>}</div></div>
  </>;
}

export function PublicationsPage() {
  const queryClient = useQueryClient();
  const data = useQuery({ queryKey:['distributions'], queryFn:()=>api<Json[]>('/api/v1/publications/distributions?limit=100'), refetchInterval:15_000 });
  const schedule = useMutation({ mutationFn:(input:{id:string,at:string})=>api<Json>(`/api/v1/publications/deliveries/${input.id}/schedule`,{method:'POST',body:JSON.stringify({scheduledAt:input.at})}), onSuccess:()=>void queryClient.invalidateQueries({queryKey:['distributions']}) });
  const publish = useMutation({ mutationFn:(id:string)=>api<Json>(`/api/v1/publications/deliveries/${id}/publish-now`,{method:'POST'}), onSuccess:()=>void queryClient.invalidateQueries({queryKey:['distributions']}) });
  return <>
    <PageHeader title="Publications" description="Per-platform delivery control" />
    {data.isLoading?<div className="skeleton-table"/>:data.isError?<ErrorState error={data.error}/>:list(data.data).length?<div className="publication-list">{list(data.data).flatMap((distribution)=>list(distribution.deliveries).map((delivery)=>(
      <div className="publication-row" key={String(delivery.id)}><div className="platform-icon">{String(delivery.provider).slice(0,2).toUpperCase()}</div><div className="publication-main"><strong>Content publication</strong><span>{String(delivery.provider)} · {delivery.scheduledAt?new Date(String(delivery.scheduledAt)).toLocaleString():delivery.publishedAt?new Date(String(delivery.publishedAt)).toLocaleString():'No schedule'}</span></div><StatusBadge status={String(delivery.status)}/><div className="card-actions"><button className="secondary-button" disabled={publish.isPending||delivery.status==='published'} onClick={()=>publish.mutate(String(delivery.id))}><Play size={14}/>Now</button><button className="secondary-button" onClick={()=>{const at=window.prompt('ISO 8601 publication time',new Date(Date.now()+3600_000).toISOString()); if(at)schedule.mutate({id:String(delivery.id),at});}}>Schedule</button></div></div>
    )))} </div>:<EmptyState title="No distributions" description="Ready content can create platform deliveries." />}
  </>;
}

export function CalendarPage() {
  const data = useQuery({
    queryKey:['calendar-distributions'],
    queryFn:()=>api<Json[]>('/api/v1/publications/distributions?limit=100'),
  });
  const deliveries = list(data.data).flatMap((distribution)=>list(distribution.deliveries));
  const scheduled = deliveries.filter((delivery)=>delivery.status==='scheduled'||delivery.status==='queued'||delivery.status==='published');
  return <>
    <PageHeader title="Calendar" description="Publication delivery timeline" />
    {data.isLoading?<div className="skeleton-table"/>:data.isError?<ErrorState error={data.error}/>:scheduled.length?
      <div className="calendar-agenda">{scheduled.map((delivery)=>(
        <div className="agenda-row" key={String(delivery.id)}><div className="agenda-date">{delivery.scheduledAt?new Date(String(delivery.scheduledAt)).toLocaleDateString():delivery.publishedAt?new Date(String(delivery.publishedAt)).toLocaleDateString():'Queued'}</div><div className="agenda-line"/><div><strong>{String(delivery.provider)} publication</strong><span>{delivery.scheduledAt?new Date(String(delivery.scheduledAt)).toLocaleTimeString():''}</span></div><StatusBadge status={String(delivery.status)}/></div>
      ))}</div>:<EmptyState title="No publication events" description="Scheduling or publishing activity will appear here."/>
    }
  </>;
}

export function ConnectionsPage() {
  const queryClient = useQueryClient();
  const connections = useQuery({queryKey:['connections'],queryFn:()=>api<Json[]>('/api/v1/connections')});
  const disconnect = useMutation({
    mutationFn:(provider:string)=>api<Json>(`/api/v1/connections/${provider}`,{method:'DELETE'}),
    onSuccess:()=>void queryClient.invalidateQueries({queryKey:['connections']}),
  });
  return <>
    <PageHeader title="Connections" description="Social publishing accounts" />
    {connections.isLoading?<div className="card-grid"><div className="skeleton-card"/></div>:connections.isError?<ErrorState error={connections.error}/>:list(connections.data).length?
      <div className="card-grid">{list(connections.data).map((connection)=><article className="account-card" key={String(connection.provider)}><div className="account-heading"><div className="platform-icon">{String(connection.provider).slice(0,2).toUpperCase()}</div><div><strong>{String(connection.displayName ?? connection.provider)}</strong><span>@{String(connection.username ?? connection.externalId ?? 'connected')}</span></div></div><StatusBadge status={String(connection.status)}/><dl><div><dt>Scopes</dt><dd>{list(connection.grantedScopes).join(', ')||'Not reported'}</dd></div><div><dt>Validation</dt><dd>{connection.lastValidatedAt?new Date(String(connection.lastValidatedAt)).toLocaleString():'Not reported'}</dd></div></dl><button className="danger-button" disabled={disconnect.isPending} onClick={()=>disconnect.mutate(String(connection.provider))}>Disconnect</button></article>)}</div>
      :<EmptyState title="No connected accounts" description="Start an OAuth connection from the backend owner flow."/>
    }
  </>;
}

export function AnalyticsPage() {
  const analytics = useQuery({queryKey:['analytics-overview'],queryFn:()=>api<Json>('/api/v1/analytics/overview')});
  const generation = useQuery({queryKey:['analytics-generation'],queryFn:()=>api<Json>('/api/v1/analytics/generation')});
  const publications = useQuery({queryKey:['analytics-publications'],queryFn:()=>api<Json>('/api/v1/analytics/publications')});
  if(analytics.isLoading||generation.isLoading||publications.isLoading)return <div className="skeleton-grid"><div className="skeleton-card"/></div>;
  if(analytics.isError)return <ErrorState error={analytics.error}/>;
  return <>
    <PageHeader title="Analytics" description="Production and delivery metrics from persisted records"/>
    <section className="kpi-grid"><div className="stat-card"><span>Content created</span><strong>{String(analytics.data?.contentCreated??0)}</strong></div><div className="stat-card"><span>Generations</span><strong>{String(analytics.data?.generations??0)}</strong></div><div className="stat-card"><span>Deliveries</span><strong>{String(analytics.data?.deliveries??0)}</strong></div><div className="stat-card"><span>Average duration</span><strong>{Number(generation.data?.averageDurationSeconds??0).toFixed(1)}s</strong></div></section>
    <section className="dashboard-grid"><div className="panel"><div className="panel-header"><h2>Generation status</h2></div>{list(generation.data?.statuses).length?<div className="compact-list">{list(generation.data?.statuses).map((row)=><div className="compact-row" key={String(row.status)}><strong>{String(row.status)}</strong><span>{String(row.count)}</span></div>)}</div>:<EmptyState title="No generation data" description="Activity from the selected period was not found."/>}</div><div className="panel"><div className="panel-header"><h2>Publications by status</h2></div>{list(publications.data?.statuses).length?<div className="compact-list">{list(publications.data?.statuses).map((row)=><div className="compact-row" key={String(row.status)}><strong>{String(row.status)}</strong><span>{String(row.count)}</span></div>)}</div>:<EmptyState title="No publication data" description="Activity from the selected period was not found."/>}</div></section>
  </>;
}

export function ActivityPage() {
  const [category,setCategory]=useState('');
  const [search,setSearch]=useState('');
  const activity=useQuery({queryKey:['activity',category,search],queryFn:()=>api<Json[]>(`/api/v1/activity?limit=100&category=${encodeURIComponent(category)}&search=${encodeURIComponent(search)}`)});
  return <>
    <PageHeader title="Activity" description="Audit and operational event history"/>
    <div className="filter-bar"><select className="text-input" value={category} onChange={(e)=>setCategory(e.target.value)}><option value="">All categories</option><option value="generation_run">Generation</option><option value="publication_delivery">Publishing</option><option value="prompt">Prompts</option><option value="content">Content</option><option value="system">System</option></select><input className="text-input" value={search} onChange={(e)=>setSearch(e.target.value)} placeholder="Search activity"/></div>
    {activity.isLoading?<div className="skeleton-table"/>:activity.isError?<ErrorState error={activity.error}/>:list(activity.data).length?<div className="timeline">{list(activity.data).map((event)=><div className="timeline-item" key={String(event.id)}><span className="timeline-dot"/><div><strong>{String(event.event_type)}</strong><span>{event.created_at?new Date(String(event.created_at)).toLocaleString():''} · {String(event.subject_type)} {String(event.subject_id??'')}</span></div></div>)}</div>:<EmptyState title="No matching events" description="Try clearing category or search filters."/>}
  </>;
}

export function SettingsPage() {
  const schedule=useQuery({queryKey:['schedule'],queryFn:()=>api<Json>('/api/v1/production/schedule')});
  const health=useQuery({queryKey:['settings-health'],queryFn:()=>api<Json>('/api/v1/dashboard/health')});
  const [paused,setPaused]=useState<boolean|undefined>(undefined);
  const queryClient=useQueryClient();
  const mutation=useMutation({
    mutationFn:(value:boolean)=>api<Json>('/api/v1/production/schedule',{method:'PATCH',body:JSON.stringify({paused:value})}),
    onSuccess:()=>void queryClient.invalidateQueries({queryKey:['schedule']}),
  });
  if(schedule.isLoading)return <div className="skeleton-table"/>;
  if(schedule.isError)return <ErrorState error={schedule.error}/>;
  const isPaused=paused??Boolean(schedule.data?.paused);
  return <>
    <PageHeader title="Settings" description="Generation schedule and system configuration"/>
    <div className="settings-grid"><section className="panel"><h2>Generation schedule</h2><dl><div><dt>Timezone</dt><dd>{String(schedule.data?.timezone)}</dd></div><div><dt>Daily quota</dt><dd>{String(schedule.data?.dailyQuota)}</dd></div><div><dt>Window</dt><dd>{String(schedule.data?.windowStart)}–{String(schedule.data?.windowEnd)}</dd></div></dl><div className="toggle-row"><div><strong>Pause generation</strong><span>Stop scheduled and manual queue processing</span></div><button className={isPaused?'toggle on':'toggle'} disabled={mutation.isPending} onClick={()=>{const next=!isPaused;setPaused(next);mutation.mutate(next);}} aria-pressed={isPaused}><span/></button></div></section><section className="panel"><h2>System</h2>{health.isLoading?<div className="skeleton-line"/>:health.isError?<ErrorState error={health.error}/>:<><HealthRow label="Backend" value={String(health.data?.status??'unknown')}/><HealthRow label="Database" value={String((health.data?.checks as Json|undefined)?.database??'unknown')}/><HealthRow label="Redis" value={String((health.data?.checks as Json|undefined)?.redis??'unknown')}/></>}</section></div>
  </>;
}
