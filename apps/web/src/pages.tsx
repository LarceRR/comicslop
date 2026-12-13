import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Archive,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Clock3,
  Copy,
  ExternalLink,
  Eye,
  FileClock,
  Image as ImageIcon,
  LoaderCircle,
  ArrowDown,
  ArrowUp,
  Grid2X2,
  List,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Calendar,
  Card,
  Checkbox,
  Collapse,
  Descriptions,
  Divider,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Popconfirm,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
  Upload as AntUpload,
} from 'antd';
import { SiInstagram, SiVk } from '@icons-pack/react-simple-icons';
import { ApiError, api } from './api';

type Json = Record<string, unknown>;
type ContentResponse = { items: Json[]; limit: number; offset: number };
type Delivery = Json & {
  id: string;
  provider: string;
  status: string;
  scheduledAt?: string | null;
  publishedAt?: string | null;
  createdAt?: string | null;
  lastError?: string | null;
  permalink?: string | null;
  externalPostId?: string | null;
};
type Distribution = Json & {
  id: string;
  contentItemId: string;
  contentTitle?: string | null;
  contentCaption?: string | null;
  coverAssetId?: string | null;
  deliveries?: Delivery[];
};

const list = (value: unknown): Json[] => (Array.isArray(value) ? (value as Json[]) : []);
const str = (value: unknown, fallback = '—') =>
  typeof value === 'string' && value.length ? value : fallback;
const num = (value: unknown) => (typeof value === 'number' ? value : Number(value ?? 0));
const formatDate = (value: unknown) => (value ? new Date(String(value)).toLocaleString() : '—');
const localDateKey = (date: Date) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
const localInputDate = (date: Date) => {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
};
const statusTone = (status: string) => {
  const normalized = status.toLowerCase();
  if (
    [
      'ready',
      'published',
      'ok',
      'connected',
      'completed',
      'active',
      'success',
      'finished',
    ].includes(normalized)
  )
    return 'success';
  if (['failed', 'error', 'degraded', 'needs_reauth', 'cancelled', 'unknown'].includes(normalized))
    return 'error';
  if (['running', 'queued', 'scheduled', 'publishing', 'processing'].includes(normalized))
    return 'warning';
  return 'neutral';
};

function PageHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        <Typography.Title level={1} className="page-title">
          {title}
        </Typography.Title>
        {description && <Typography.Text type="secondary">{description}</Typography.Text>}
      </div>
      {action}
    </div>
  );
}

function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : 'Unexpected API error';
  return (
    <Alert
      className="error-state"
      type="error"
      showIcon
      message="Unable to load data"
      description={message}
      action={
        onRetry && (
          <Button onClick={onRetry}>
            <RefreshCw size={14} />
            Try again
          </Button>
        )
      }
    />
  );
}

function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <Empty
      className="empty-state"
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <>
          <Typography.Text strong>{title}</Typography.Text>
          <br />
          <Typography.Text type="secondary">{description}</Typography.Text>
        </>
      }
    >
      {action}
    </Empty>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone = statusTone(status);
  return <Tag color={tone === 'neutral' ? 'default' : tone}>{status.replaceAll('_', ' ')}</Tag>;
}

function LoadingState({ rows = 3 }: { rows?: number }) {
  return (
    <div className="skeleton-grid">
      {Array.from({ length: rows }, (_, index) => (
        <Card key={index}>
          <Skeleton active paragraph={{ rows: 2 }} />
        </Card>
      ))}
    </div>
  );
}

function MutationError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <Alert
      className="inline-error"
      type="error"
      showIcon
      message={error instanceof Error ? error.message : 'Operation failed'}
    />
  );
}

function ConfirmInline({
  title,
  description,
  onCancel,
  onConfirm,
  busy,
  confirmLabel = 'Confirm',
  confirmVariant = 'danger',
}: {
  title: string;
  description: string;
  onCancel: () => void;
  onConfirm: () => void;
  busy?: boolean;
  confirmLabel?: string;
  confirmVariant?: 'danger' | 'primary';
}) {
  return (
    <Alert
      className="confirm-inline"
      type="warning"
      showIcon
      message={title}
      description={description}
      action={
        <Space>
          <Button onClick={onCancel} disabled={busy}>
            Keep
          </Button>
          <Button
            type={confirmVariant === 'primary' ? 'primary' : 'default'}
            danger={confirmVariant === 'danger'}
            onClick={onConfirm}
            loading={busy}
          >
            {busy ? 'Working…' : confirmLabel}
          </Button>
        </Space>
      }
    />
  );
}

export function Overview() {
  const summary = useQuery({
    queryKey: ['dashboard-summary'],
    queryFn: () =>
      api<{ kpis: Record<string, number>; upcoming: Json[]; checkedAt: string }>(
        '/api/v1/dashboard/summary',
      ),
    refetchInterval: 15_000,
  });
  const activity = useQuery({
    queryKey: ['dashboard-activity'],
    queryFn: () => api<Json[]>('/api/v1/dashboard/activity?limit=12'),
  });
  const health = useQuery({
    queryKey: ['dashboard-health'],
    queryFn: () => api<Json>('/api/v1/dashboard/health'),
    refetchInterval: 30_000,
  });
  if (summary.isLoading) return <LoadingState rows={6} />;
  if (summary.isError)
    return <ErrorState error={summary.error} onRetry={() => void summary.refetch()} />;
  if (!summary.data)
    return <EmptyState title="Dashboard unavailable" description="No summary data was returned." />;
  const labels: Record<string, string> = {
    totalContent: 'Total content',
    generatedToday: 'Generated today',
    activeGenerations: 'Active generations',
    readyToPublish: 'Ready to publish',
    scheduledPosts: 'Scheduled posts',
    published: 'Published',
    failedDeliveries: 'Failed deliveries',
  };
  const readiness = str(health.data?.status, 'unknown');
  return (
    <>
      <PageHeader
        title="Dashboard"
        description={new Date().toLocaleDateString(undefined, {
          weekday: 'long',
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        })}
      />
      <section className="kpi-grid">
        {Object.entries(summary.data.kpis).map(([key, value]) => (
          <Card className="stat-card" key={key}>
            <span>{labels[key] ?? key}</span>
            <strong>{value}</strong>
          </Card>
        ))}
      </section>
      <section className="dashboard-grid">
        <div className="panel">
          <div className="panel-header">
            <h2>Upcoming publications</h2>
            <span className="muted-caption">{summary.data.upcoming.length} next</span>
          </div>
          {summary.data.upcoming.length ? (
            <div className="compact-list">
              {summary.data.upcoming.map((item) => (
                <div className="compact-row" key={String(item.id)}>
                  <div className="platform-icon">
                    {str(item.provider, '?').slice(0, 2).toUpperCase()}
                  </div>
                  <div>
                    <strong>{str(item.title, 'Untitled content')}</strong>
                    <span>
                      {str(item.provider)} · {formatDate(item.scheduled_at)}
                    </span>
                  </div>
                  <StatusBadge status={str(item.status)} />
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              title="Nothing scheduled"
              description="Schedule a ready delivery to see it here."
            />
          )}
        </div>
        <div className="panel">
          <div className="panel-header">
            <h2>Recent activity</h2>
          </div>
          {activity.isLoading ? (
            <Skeleton active paragraph={false} />
          ) : activity.isError ? (
            <ErrorState error={activity.error} onRetry={() => void activity.refetch()} />
          ) : activity.data?.length ? (
            <div className="timeline">
              {activity.data.map((item) => (
                <div className="timeline-item" key={String(item.id)}>
                  <span className="timeline-dot" />
                  <div>
                    <strong>{str(item.event_type)}</strong>
                    <span>{formatDate(item.created_at)}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState title="No activity" description="System events will appear here." />
          )}
        </div>
        <div className="panel health-panel">
          <div className="panel-header">
            <h2>System health</h2>
            <StatusBadge status={readiness} />
          </div>
          {health.isLoading ? (
            <Skeleton active paragraph={false} />
          ) : health.isError ? (
            <ErrorState error={health.error} onRetry={() => void health.refetch()} />
          ) : (
            <>
              <HealthRow label="Backend" value={readiness} />
              <HealthRow
                label="Database"
                value={str((health.data?.checks as Json | undefined)?.database)}
              />
              <HealthRow
                label="Redis"
                value={str((health.data?.checks as Json | undefined)?.redis)}
              />
              <HealthRow
                label="Outbox"
                value={
                  String((health.data?.workers as Json | undefined)?.pendingOutbox ?? 0) +
                  ' pending'
                }
              />
            </>
          )}
        </div>
      </section>
    </>
  );
}

function HealthRow({ label, value }: { label: string; value: string }) {
  const ok = ['ok', 'idle', 'active'].includes(value);
  return (
    <div className="health-row">
      <span>{label}</span>
      <strong className={ok ? 'healthy' : 'unhealthy'}>
        {ok ? <Check size={14} /> : <AlertTriangle size={14} />} {value}
      </strong>
    </div>
  );
}

export function ContentPage() {
  const [params, setParams] = useSearchParams();
  const [status, setStatus] = useState(params.get('status') ?? 'all');
  const [search, setSearch] = useState(params.get('search') ?? '');
  const [selectedId, setSelectedId] = useState('');
  const [confirmId, setConfirmId] = useState('');
  const [offset, setOffset] = useState(0);
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [storyText, setStoryText] = useState('');
  const [storyJsonError, setStoryJsonError] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [confirmSlideId, setConfirmSlideId] = useState('');
  const [slideError, setSlideError] = useState('');
  const queryClient = useQueryClient();
  const content = useQuery({
    queryKey: ['content', status, search, offset],
    queryFn: () =>
      api<ContentResponse>(
        '/api/v1/content?status=' +
          encodeURIComponent(status) +
          '&search=' +
          encodeURIComponent(search) +
          '&limit=50&offset=' +
          offset,
      ),
  });
  const detail = useQuery({
    queryKey: ['content-detail', selectedId],
    queryFn: () => api<Json>('/api/v1/content/' + selectedId),
    enabled: Boolean(selectedId),
  });
  useEffect(() => {
    if (!detail.data) return;
    setTitle(str(detail.data.title, ''));
    setCaption(str(detail.data.caption, ''));
    setStoryText(JSON.stringify(detail.data.story ?? {}, null, 2));
  }, [detail.data]);
  const update = useMutation({
    mutationFn: (body: Json) =>
      api<Json>('/api/v1/content/' + selectedId, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['content'] }),
        queryClient.invalidateQueries({ queryKey: ['content-detail', selectedId] }),
      ]);
    },
  });
  const archive = useMutation({
    mutationFn: (id: string) => api<Json>('/api/v1/content/' + id + '/archive', { method: 'POST' }),
    onSuccess: async () => {
      setConfirmId('');
      setSelectedId('');
      await queryClient.invalidateQueries({ queryKey: ['content'] });
    },
  });
  const duplicate = useMutation({
    mutationFn: (id: string) =>
      api<Json>('/api/v1/content/' + id + '/duplicate', { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['content'] }),
  });
  const refreshContentDetail = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['content-detail', selectedId] }),
      queryClient.invalidateQueries({ queryKey: ['content'] }),
    ]);
  };
  const uploadSlide = useMutation({
    mutationFn: async (file: File) => {
      if (!['image/jpeg', 'image/png'].includes(file.type))
        throw new Error('Only JPEG and PNG images are supported.');
      if (file.size > 15 * 1024 * 1024) throw new Error('The image must be smaller than 15 MB.');
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('The image could not be read.'));
        reader.onload = () =>
          typeof reader.result === 'string'
            ? resolve(reader.result)
            : reject(new Error('The image could not be encoded.'));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      const positions = list(detail.data?.slides).map((slide) => num(slide.position));
      const position = positions.length ? Math.max(...positions) + 1 : 0;
      if (position > 49) throw new Error('A comic can contain no more than 50 slides.');
      return api<Json>('/api/v1/media/' + selectedId + '/slides', {
        method: 'POST',
        body: JSON.stringify({ position, base64 }),
      });
    },
    onSuccess: async () => {
      setSlideError('');
      await refreshContentDetail();
    },
    onError: (error) =>
      setSlideError(error instanceof Error ? error.message : 'Slide upload failed'),
  });
  const removeSlide = useMutation({
    mutationFn: (assetId: string) =>
      api<Json>('/api/v1/media/slides/' + assetId, { method: 'DELETE' }),
    onSuccess: async () => {
      setConfirmSlideId('');
      await refreshContentDetail();
    },
  });
  const reorderSlides = useMutation({
    mutationFn: (assetIds: string[]) =>
      api<Json>('/api/v1/media/' + selectedId + '/slides/reorder', {
        method: 'PATCH',
        body: JSON.stringify({ assetIds }),
      }),
    onSuccess: async () => await refreshContentDetail(),
  });
  const items = content.data?.items ?? [];
  const statuses = ['all', 'draft', 'ready', 'publishing', 'published', 'failed', 'archived'];
  const save = () => {
    let story: unknown;
    try {
      story = JSON.parse(storyText);
      setStoryJsonError('');
    } catch {
      setStoryJsonError(
        'Story must be valid JSON. Check commas, quotes and brackets before saving.',
      );
      return;
    }
    update.mutate({ title, caption, story });
  };
  return (
    <>
      <PageHeader
        title="Content"
        description="Production library, previews and content revisions"
      />
      <div className="filter-bar content-filter-bar">
        <Segmented
          className="tabs"
          value={status}
          options={statuses}
          onChange={(value) => {
            setStatus(value);
            setOffset(0);
          }}
        />
        <Input
          className="text-input"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setOffset(0);
          }}
          placeholder="Search title or caption"
        />
        <Segmented
          className="view-toggle"
          aria-label="Content view"
          value={viewMode}
          options={[
            { value: 'grid', label: <Grid2X2 size={15} /> },
            { value: 'list', label: <List size={15} /> },
          ]}
          onChange={(value) => setViewMode(value as 'grid' | 'list')}
        />
      </div>
      {content.isLoading ? (
        <LoadingState rows={3} />
      ) : content.isError ? (
        <ErrorState error={content.error} onRetry={() => void content.refetch()} />
      ) : items.length ? (
        viewMode === 'list' ? (
          <Table<Json>
            className="content-list-view"
            rowKey={(item) => String(item.id)}
            pagination={false}
            scroll={{ x: 720 }}
            dataSource={items}
            columns={[
              {
                title: 'Title',
                key: 'title',
                render: (_, item) => (
                  <div className="content-list-title">
                    {item.cover_asset_id ? (
                      <img
                        src={'/api/v1/media/assets/' + String(item.cover_asset_id)}
                        alt=""
                        loading="lazy"
                      />
                    ) : (
                      <ImageIcon size={17} />
                    )}
                    <div>
                      <strong>{str(item.title, 'Untitled')}</strong>
                      <small>{str(item.caption, 'No caption')}</small>
                    </div>
                  </div>
                ),
              },
              {
                title: 'Status',
                key: 'status',
                render: (_, item) => <StatusBadge status={str(item.status)} />,
              },
              { title: 'Slides', key: 'slides', render: (_, item) => num(item.slide_count) },
              {
                title: 'Updated',
                key: 'updated',
                render: (_, item) => formatDate(item.updated_at ?? item.created_at),
              },
              {
                title: 'Actions',
                key: 'actions',
                render: (_, item) => (
                  <Space className="table-actions">
                    <Button
                      className="icon-button"
                      title="Open"
                      aria-label="Open"
                      onClick={() => setSelectedId(String(item.id))}
                    >
                      <Eye size={15} />
                    </Button>
                    <Button
                      className="icon-button"
                      title="Duplicate"
                      aria-label="Duplicate"
                      disabled={duplicate.isPending}
                      onClick={() => duplicate.mutate(String(item.id))}
                    >
                      <Copy size={15} />
                    </Button>
                    <Button
                      className="icon-button"
                      title="Archive"
                      aria-label="Archive"
                      onClick={() => setConfirmId(String(item.id))}
                    >
                      <Archive size={15} />
                    </Button>
                  </Space>
                ),
              },
            ]}
          />
        ) : (
          <div className="card-grid">
            {items.map((item) => (
              <Card
                className="content-card"
                key={String(item.id)}
                styles={{ body: { padding: 12 } }}
                cover={
                  <Button
                    type="text"
                    className="content-cover content-cover-button"
                    onClick={() => setSelectedId(String(item.id))}
                    aria-label={'Open ' + str(item.title)}
                  >
                    {item.cover_asset_id ? (
                      <img
                        src={'/api/v1/media/assets/' + String(item.cover_asset_id)}
                        alt={str(item.title)}
                        loading="lazy"
                      />
                    ) : (
                      <ImageIcon size={28} />
                    )}
                    <span>
                      {num(item.slide_count)} slides · {str(item.status)}
                    </span>
                  </Button>
                }
              >
                <div className="content-card-body">
                  <div className="card-title-row">
                    <strong>{str(item.title, 'Untitled')}</strong>
                    <StatusBadge status={str(item.status)} />
                  </div>
                  <p>{str(item.caption, 'No caption')}</p>
                  <span className="muted-caption">{formatDate(item.created_at)}</span>
                  <div className="card-actions">
                    <Button
                      className="secondary-button"
                      onClick={() => setSelectedId(String(item.id))}
                    >
                      <Eye size={14} />
                      Open
                    </Button>
                    <Button
                      className="secondary-button"
                      disabled={duplicate.isPending}
                      onClick={() => duplicate.mutate(String(item.id))}
                    >
                      <Copy size={14} />
                      Duplicate
                    </Button>
                    <Button className="danger-button" onClick={() => setConfirmId(String(item.id))}>
                      <Archive size={14} />
                      Archive
                    </Button>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )
      ) : (
        <EmptyState
          title="No content found"
          description="Generated and imported materials will appear here."
        />
      )}
      {items.length > 0 && (
        <div className="pagination-bar">
          <span className="muted-caption">
            Showing {offset + 1}–{offset + items.length} · Page {Math.floor(offset / 50) + 1}
          </span>
          <div className="card-actions">
            <Button
              className="secondary-button"
              disabled={offset === 0 || content.isFetching}
              onClick={() => setOffset((value) => Math.max(0, value - 50))}
            >
              <ArrowLeft size={14} />
              Previous
            </Button>
            <Button
              className="secondary-button"
              disabled={items.length < 50 || content.isFetching}
              onClick={() => setOffset((value) => value + 50)}
            >
              Next
              <ArrowRight size={14} />
            </Button>
          </div>
        </div>
      )}
      <MutationError error={archive.error || duplicate.error} />
      {confirmId && (
        <ConfirmInline
          title="Archive this material?"
          description="It will leave the active content library. The underlying media and publication history are preserved."
          onCancel={() => setConfirmId('')}
          onConfirm={() => archive.mutate(confirmId)}
          busy={archive.isPending}
        />
      )}
      {selectedId && (
        <Drawer
          open
          onClose={() => setSelectedId('')}
          title={
            <div>
              <span className="eyebrow">CONTENT ITEM</span>
              <Typography.Title level={4} style={{ margin: '4px 0 0' }}>
                {str(detail.data?.title, 'Content details')}
              </Typography.Title>
            </div>
          }
          width="min(840px, 94vw)"
          className="detail-drawer"
          styles={{ body: { padding: 22 } }}
        >
          {detail.isLoading ? (
            <LoadingState rows={2} />
          ) : detail.isError ? (
            <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
          ) : (
            detail.data && (
              <>
                <div className="slides-manager-header">
                  <div>
                    <h3>Comic slides</h3>
                    <span>
                      {list(detail.data.slides).length} / 50 slides · JPEG or PNG · max 15 MB each
                    </span>
                  </div>
                  <AntUpload
                    accept="image/jpeg,image/png"
                    showUploadList={false}
                    disabled={uploadSlide.isPending || list(detail.data.slides).length >= 50}
                    beforeUpload={(file) => {
                      uploadSlide.mutate(file);
                      return AntUpload.LIST_IGNORE;
                    }}
                  >
                    <Button
                      className="secondary-button upload-slide-button"
                      icon={<Upload size={14} />}
                      loading={uploadSlide.isPending}
                    >
                      Add slide
                    </Button>
                  </AntUpload>
                </div>
                {slideError && (
                  <Alert className="inline-error" type="error" showIcon message={slideError} />
                )}
                <MutationError error={removeSlide.error || reorderSlides.error} />
                <div className="slide-strip">
                  {list(detail.data.slides).map((slide, index, slides) => (
                    <figure key={String(slide.id)}>
                      <img
                        src={'/api/v1/media/assets/' + String(slide.id)}
                        alt={'Slide ' + String(num(slide.position) + 1)}
                        loading="lazy"
                      />
                      <figcaption>
                        Slide {String(index + 1)} · {str(slide.mime_type)}
                      </figcaption>
                      <div className="slide-controls">
                        <Button
                          className="icon-button"
                          title="Move up"
                          aria-label="Move up"
                          disabled={index === 0 || reorderSlides.isPending}
                          onClick={() =>
                            reorderSlides.mutate(
                              slides
                                .map((entry) => String(entry.id))
                                .map((id, i, ids) => {
                                  if (i === index - 1) return ids[index];
                                  if (i === index) return ids[index - 1];
                                  return id;
                                }),
                            )
                          }
                        >
                          <ArrowUp size={14} />
                        </Button>
                        <Button
                          className="icon-button"
                          title="Move down"
                          aria-label="Move down"
                          disabled={index === slides.length - 1 || reorderSlides.isPending}
                          onClick={() =>
                            reorderSlides.mutate(
                              slides
                                .map((entry) => String(entry.id))
                                .map((id, i, ids) => {
                                  if (i === index + 1) return ids[index];
                                  if (i === index) return ids[index + 1];
                                  return id;
                                }),
                            )
                          }
                        >
                          <ArrowDown size={14} />
                        </Button>
                        <Button
                          className="danger-button"
                          onClick={() => setConfirmSlideId(String(slide.id))}
                        >
                          <Trash2 size={13} />
                          Remove
                        </Button>
                      </div>
                      {confirmSlideId === String(slide.id) && (
                        <ConfirmInline
                          title="Remove this slide?"
                          description="The image will be removed from R2 and from future publication payloads. Existing published posts are not changed."
                          onCancel={() => setConfirmSlideId('')}
                          onConfirm={() => removeSlide.mutate(String(slide.id))}
                          busy={removeSlide.isPending}
                          confirmLabel="Remove slide"
                        />
                      )}
                    </figure>
                  ))}
                </div>
                <div className="editor-grid">
                  <label>
                    Title
                    <Input
                      className="text-input"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </label>
                  <label>
                    Caption
                    <Input.TextArea
                      className="text-input"
                      value={caption}
                      onChange={(e) => setCaption(e.target.value)}
                    />
                  </label>
                  <label className="full-span">
                    Story JSON
                    <Input.TextArea
                      className="text-input code-editor"
                      value={storyText}
                      onChange={(e) => setStoryText(e.target.value)}
                    />
                  </label>
                </div>
                {storyJsonError && (
                  <Alert className="inline-error" type="error" showIcon message={storyJsonError} />
                )}
                <MutationError error={update.error} />
                <div className="detail-actions">
                  <Button className="secondary-button" onClick={() => setSelectedId('')}>
                    Close
                  </Button>
                  <Button className="primary-button" disabled={update.isPending} onClick={save}>
                    <Save size={15} />
                    {update.isPending ? 'Saving…' : 'Save changes'}
                  </Button>
                </div>
                <div className="detail-subsection">
                  <div className="panel-header">
                    <h3>Delivery status</h3>
                    <a className="text-link" href="/publications">
                      Manage publications <ArrowRight size={12} />
                    </a>
                  </div>
                  {list(detail.data.deliveries).length ? (
                    list(detail.data.deliveries).map((delivery) => (
                      <div className="compact-row delivery-history-row" key={String(delivery.id)}>
                        <div>
                          <strong>{str(delivery.provider).toUpperCase()}</strong>
                          <span>
                            {delivery.scheduled_at
                              ? 'Scheduled ' + formatDate(delivery.scheduled_at)
                              : delivery.published_at
                                ? 'Published ' + formatDate(delivery.published_at)
                                : 'Created ' + formatDate(delivery.created_at)}
                          </span>
                        </div>
                        <StatusBadge status={str(delivery.status)} />
                        {delivery.external_post_id ? (
                          <span className="muted-caption">
                            ID: {str(delivery.external_post_id)}
                          </span>
                        ) : null}
                        {delivery.permalink ? (
                          <a
                            className="text-link"
                            href={String(delivery.permalink)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <ExternalLink size={12} />
                            Open post
                          </a>
                        ) : null}
                        {delivery.last_error ? (
                          <span className="error-text">{str(delivery.last_error)}</span>
                        ) : null}
                      </div>
                    ))
                  ) : (
                    <span className="muted-caption">No publication deliveries yet.</span>
                  )}
                </div>
                <div className="detail-subsection">
                  <h3>Change history</h3>
                  {list(detail.data.history).length ? (
                    list(detail.data.history).map((entry) => (
                      <div className="timeline-item" key={String(entry.id)}>
                        <span className="timeline-dot" />
                        <div>
                          <strong>{str(entry.change_type)}</strong>
                          <span>{formatDate(entry.created_at)}</span>
                        </div>
                      </div>
                    ))
                  ) : (
                    <span className="muted-caption">No edits recorded.</span>
                  )}
                </div>
              </>
            )
          )}
        </Drawer>
      )}
    </>
  );
}

export function GenerationPage() {
  const [brief, setBrief] = useState('');
  const [showCreateConfirmation, setShowCreateConfirmation] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const queryClient = useQueryClient();
  const runs = useQuery({
    queryKey: ['runs'],
    queryFn: () => api<Json[]>('/api/v1/production/runs?limit=50'),
    refetchInterval: 8_000,
  });
  const detail = useQuery({
    queryKey: ['run-detail', selectedId],
    queryFn: () => api<Json>('/api/v1/production/runs/' + selectedId),
    enabled: Boolean(selectedId),
    refetchInterval: 5_000,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['runs'] });
  const create = useMutation({
    mutationFn: () =>
      api<Json>('/api/v1/production/runs', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'crm-' + crypto.randomUUID() },
        body: JSON.stringify({ brief }),
      }),
    onSuccess: async () => {
      setBrief('');
      await refresh();
    },
  });
  const retry = useMutation({
    mutationFn: (id: string) =>
      api<Json>('/api/v1/production/runs/' + id + '/retry', { method: 'POST' }),
    onSuccess: () => void refresh(),
  });
  const cancel = useMutation({
    mutationFn: (id: string) =>
      api<Json>('/api/v1/production/runs/' + id + '/cancel', { method: 'POST' }),
    onSuccess: () => void refresh(),
  });
  return (
    <>
      <PageHeader title="Generation" description="Create and monitor production runs" />
      <div className="panel create-panel">
        <Input.TextArea
          className="text-input"
          value={brief}
          onChange={(event) => setBrief(event.target.value)}
          placeholder="Describe the comic, characters, tone and target language…"
        />
        <Button
          className="primary-button"
          disabled={brief.trim().length < 10 || create.isPending}
          onClick={() => setShowCreateConfirmation(true)}
        >
          <Play size={16} />
          {create.isPending ? 'Starting…' : 'Create generation'}
        </Button>
        {showCreateConfirmation && (
          <ConfirmInline
            title="Start a paid generation?"
            description="This starts text and image model requests and may consume Replicate provider credits."
            onCancel={() => setShowCreateConfirmation(false)}
            onConfirm={() => {
              create.mutate();
              setShowCreateConfirmation(false);
            }}
            busy={create.isPending}
            confirmVariant="primary"
            confirmLabel="Start generation"
          />
        )}
      </div>
      <MutationError error={create.error || retry.error || cancel.error} />
      {runs.isLoading ? (
        <LoadingState rows={3} />
      ) : runs.isError ? (
        <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />
      ) : runs.data?.length ? (
        <Table<Json>
          className="data-table"
          rowKey={(run) => String(run.id)}
          pagination={false}
          scroll={{ x: 760 }}
          dataSource={runs.data}
          columns={[
            {
              title: 'Run',
              key: 'id',
              render: (_, run) => (
                <Button
                  className="text-link"
                  type="link"
                  onClick={() => setSelectedId(String(run.id))}
                >
                  {String(run.id).slice(0, 8)}
                </Button>
              ),
            },
            { title: 'Brief', key: 'brief', render: (_, run) => str(run.brief).slice(0, 90) },
            {
              title: 'Stage',
              key: 'stage',
              render: (_, run) => str(run.currentStage ?? run.current_stage),
            },
            {
              title: 'Status',
              key: 'status',
              render: (_, run) => <StatusBadge status={str(run.status)} />,
            },
            {
              title: 'Created',
              key: 'created',
              render: (_, run) => formatDate(run.createdAt ?? run.created_at),
            },
            {
              title: 'Actions',
              key: 'actions',
              render: (_, run) => (
                <Space className="table-actions">
                  <Button
                    className="icon-button"
                    title="Details"
                    aria-label="Details"
                    onClick={() => setSelectedId(String(run.id))}
                  >
                    <Eye size={15} />
                  </Button>
                  {['failed', 'qa_failed'].includes(str(run.status)) && (
                    <Button
                      className="icon-button"
                      title="Retry"
                      aria-label="Retry"
                      disabled={retry.isPending}
                      onClick={() => retry.mutate(String(run.id))}
                    >
                      <RotateCcw size={15} />
                    </Button>
                  )}
                  {str(run.status) === 'queued' && (
                    <Button
                      className="icon-button"
                      title="Cancel"
                      aria-label="Cancel"
                      disabled={cancel.isPending}
                      onClick={() => cancel.mutate(String(run.id))}
                    >
                      <X size={15} />
                    </Button>
                  )}
                </Space>
              ),
            },
          ]}
        />
      ) : (
        <EmptyState
          title="No generation runs"
          description="Create the first production run above."
        />
      )}
      {selectedId && (
        <Drawer
          open
          onClose={() => setSelectedId('')}
          title={
            <div>
              <span className="eyebrow">GENERATION RUN</span>
              <Typography.Title level={4} style={{ margin: '4px 0 0' }}>
                {selectedId.slice(0, 8)}
              </Typography.Title>
            </div>
          }
          width="min(680px, 94vw)"
          className="detail-drawer"
          styles={{ body: { padding: 22 } }}
        >
          {detail.isLoading ? (
            <LoadingState rows={2} />
          ) : detail.isError ? (
            <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
          ) : (
            <>
              <div className="run-status-block">
                <StatusBadge status={str(detail.data?.status)} />
                <strong>{str(detail.data?.currentStage ?? detail.data?.current_stage)}</strong>
                <span>Started {formatDate(detail.data?.startedAt ?? detail.data?.started_at)}</span>
              </div>
              <h3>Input brief</h3>
              <p className="preformatted">{str(detail.data?.brief)}</p>
              <h3>Stage timeline</h3>
              {list(detail.data?.stages).length ? (
                <div className="stage-timeline">
                  {list(detail.data?.stages).map((stage) => (
                    <div className="stage-row" key={String(stage.id)}>
                      <div>
                        <strong>{str(stage.stage)}</strong>
                        <span>
                          Attempt {num(stage.attempt)} · {str(stage.provider, 'internal')} ·{' '}
                          {formatDate(stage.started_at)}
                        </span>
                      </div>
                      <StatusBadge status={str(stage.status)} />
                      {stage.error_message ? (
                        <p className="error-text">{str(stage.error_message)}</p>
                      ) : null}
                      {Object.keys((stage.output_metadata as Json | undefined) ?? {}).length > 0 ? (
                        <pre>{JSON.stringify(stage.output_metadata, null, 2)}</pre>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <span className="muted-caption">No stages have been recorded yet.</span>
              )}
              <h3>Quality diagnostics</h3>
              <pre className="json-panel">
                {JSON.stringify(detail.data?.diagnostics ?? [], null, 2)}
              </pre>
              {detail.data?.error ? (
                <Alert
                  className="inline-error"
                  type="error"
                  showIcon
                  message={str(detail.data.error)}
                />
              ) : null}
            </>
          )}
        </Drawer>
      )}
    </>
  );
}

export function PromptsPage() {
  const [selectedId, setSelectedId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Story generation');
  const [model, setModel] = useState('');
  const [promptText, setPromptText] = useState('');
  const [variablesText, setVariablesText] = useState('{}');
  const [previewValues, setPreviewValues] = useState(
    '{"topic":"A lost robot","style":"cinematic"}',
  );
  const queryClient = useQueryClient();
  const prompts = useQuery({
    queryKey: ['prompts'],
    queryFn: () => api<Json[]>('/api/v1/prompts'),
  });
  const detail = useQuery({
    queryKey: ['prompt-detail', selectedId],
    queryFn: () => api<Json>('/api/v1/prompts/' + selectedId),
    enabled: Boolean(selectedId),
  });
  const versions = useQuery({
    queryKey: ['prompt-versions', selectedId],
    queryFn: () => api<Json[]>('/api/v1/prompts/' + selectedId + '/versions'),
    enabled: Boolean(selectedId),
  });
  const executions = useQuery({
    queryKey: ['prompt-executions', selectedId],
    queryFn: () => api<Json[]>('/api/v1/prompts/' + selectedId + '/executions'),
    enabled: Boolean(selectedId),
  });
  useEffect(() => {
    if (!detail.data) return;
    setName(str(detail.data.name, ''));
    setDescription(str(detail.data.description, ''));
    setCategory(str(detail.data.category, 'Custom'));
    setModel(str(detail.data.model, ''));
    const active = detail.data.activeVersion as Json | null;
    setPromptText(str(active?.prompt_text, ''));
    setVariablesText(JSON.stringify(active?.variables ?? [], null, 2));
  }, [detail.data]);
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['prompts'] }),
      queryClient.invalidateQueries({ queryKey: ['prompt-detail', selectedId] }),
      queryClient.invalidateQueries({ queryKey: ['prompt-versions', selectedId] }),
    ]);
  };
  const create = useMutation({
    mutationFn: () =>
      api<Json>('/api/v1/prompts', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description,
          category,
          model: model || null,
          promptText,
          variables: JSON.parse(variablesText),
        }),
      }),
    onSuccess: async (created) => {
      setSelectedId(String(created.id));
      await queryClient.invalidateQueries({ queryKey: ['prompts'] });
    },
  });
  const saveMetadata = useMutation({
    mutationFn: () =>
      api<Json>('/api/v1/prompts/' + selectedId, {
        method: 'PATCH',
        body: JSON.stringify({ name, description, category }),
      }),
    onSuccess: () => void refresh(),
  });
  const createVersion = useMutation({
    mutationFn: () =>
      api<Json>('/api/v1/prompts/' + selectedId + '/versions', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description,
          category,
          model: model || null,
          promptText,
          variables: JSON.parse(variablesText),
        }),
      }),
    onSuccess: () => void refresh(),
  });
  const activate = useMutation({
    mutationFn: (versionId: string) =>
      api<Json>('/api/v1/prompts/' + selectedId + '/activate', {
        method: 'POST',
        body: JSON.stringify({ versionId }),
      }),
    onSuccess: () => void refresh(),
  });
  const archive = useMutation({
    mutationFn: () => api<Json>('/api/v1/prompts/' + selectedId, { method: 'DELETE' }),
    onSuccess: async () => {
      setSelectedId('');
      await queryClient.invalidateQueries({ queryKey: ['prompts'] });
    },
  });
  let preview = promptText;
  try {
    const values = JSON.parse(previewValues) as Record<string, unknown>;
    for (const [key, value] of Object.entries(values))
      preview = preview.split('{{' + key + '}}').join(String(value));
  } catch {
    // Keep the unresolved template visible until valid JSON is entered.
  }
  return (
    <>
      <PageHeader
        title="Prompts"
        description="Versioned prompt templates and execution history"
        action={<span className="eyebrow">PROMPT LIBRARY</span>}
      />
      <div className="prompt-workspace">
        <section className="panel prompt-library">
          <div className="panel-header">
            <h2>Library</h2>
            <Button
              className="icon-button"
              title="New prompt"
              onClick={() => {
                setSelectedId('');
                setName('');
                setDescription('');
                setCategory('Story generation');
                setModel('');
                setPromptText('');
                setVariablesText('[]');
              }}
            >
              <Plus size={16} />
            </Button>
          </div>
          {prompts.isLoading ? (
            <Skeleton active paragraph={false} />
          ) : prompts.isError ? (
            <ErrorState error={prompts.error} onRetry={() => void prompts.refetch()} />
          ) : prompts.data?.length ? (
            <div className="compact-list">
              {prompts.data.map((prompt) => (
                <Button
                  type="text"
                  className={
                    selectedId === String(prompt.id)
                      ? 'prompt-list-item selected'
                      : 'prompt-list-item'
                  }
                  key={String(prompt.id)}
                  onClick={() => setSelectedId(String(prompt.id))}
                >
                  <span className="prompt-list-copy">
                    <strong>{str(prompt.name)}</strong>
                    <small>
                      {str(prompt.category)} · {num(prompt.usage_count)} uses
                    </small>
                  </span>
                  <StatusBadge status={str(prompt.status)} />
                </Button>
              ))}
            </div>
          ) : (
            <EmptyState
              title="No prompts yet"
              description="Create a template to start building a reusable prompt library."
            />
          )}
        </section>
        <section className="panel prompt-editor">
          <div className="panel-header">
            <h2>{selectedId ? 'Edit prompt' : 'New prompt'}</h2>
            {selectedId && (
              <Button
                className="danger-button"
                onClick={() => archive.mutate()}
                disabled={archive.isPending}
              >
                <Archive size={14} />
                Archive
              </Button>
            )}
          </div>
          <label>
            Name
            <Input
              className="text-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Story generation v1"
            />
          </label>
          <label>
            Description
            <Input
              className="text-input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What this prompt is responsible for"
            />
          </label>
          <div className="editor-row">
            <label>
              Category
              <Select
                className="text-input"
                value={category}
                onChange={setCategory}
                options={[
                  'Story generation',
                  'Story critique',
                  'Story revision',
                  'Image generation',
                  'Character description',
                  'Style description',
                  'Quality control',
                  'Caption generation',
                  'Custom',
                ].map((value) => ({ value, label: value }))}
              />
            </label>
            <label>
              Model
              <Input
                className="text-input"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="Provider model ID"
              />
            </label>
          </div>
          <label>
            Prompt template
            <Input.TextArea
              className="text-input prompt-text"
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              placeholder="Use variables such as {{topic}}, {{characters}} and {{style}}"
            />
          </label>
          <label>
            Variables schema (JSON)
            <Input.TextArea
              className="text-input code-editor"
              value={variablesText}
              onChange={(e) => setVariablesText(e.target.value)}
              placeholder='[{"name":"topic","description":"Comic topic"}]'
            />
          </label>
          <MutationError
            error={
              create.error ||
              saveMetadata.error ||
              createVersion.error ||
              activate.error ||
              archive.error
            }
          />
          <div className="card-actions">
            {selectedId ? (
              <>
                <Button
                  className="secondary-button"
                  onClick={() => saveMetadata.mutate()}
                  disabled={
                    saveMetadata.isPending ||
                    (model || '') !==
                      String(
                        (detail.data?.activeVersion as Json | null)?.model ??
                          detail.data?.model ??
                          '',
                      )
                  }
                >
                  Save details
                </Button>
                <Button
                  className="primary-button"
                  onClick={() => createVersion.mutate()}
                  disabled={!promptText.trim() || createVersion.isPending}
                >
                  <Plus size={15} />
                  Create version
                </Button>
                {(model || '') !==
                  String(
                    (detail.data?.activeVersion as Json | null)?.model ?? detail.data?.model ?? '',
                  ) && (
                  <span className="muted-caption">
                    Model changes are versioned. Create a new version to apply the selected model.
                  </span>
                )}
              </>
            ) : (
              <Button
                className="primary-button"
                onClick={() => create.mutate()}
                disabled={!name.trim() || !promptText.trim() || create.isPending}
              >
                <Save size={15} />
                Create prompt
              </Button>
            )}
          </div>
        </section>
      </div>
      {selectedId && (
        <>
          <section className="panel version-panel">
            <div className="panel-header">
              <h2>Versions</h2>
              <span className="muted-caption">
                Activate a previous version without deleting newer ones
              </span>
            </div>
            {versions.isLoading ? (
              <Skeleton active />
            ) : versions.isError ? (
              <ErrorState error={versions.error} />
            ) : versions.data?.length ? (
              <Table<Json>
                className="data-table"
                rowKey={(version) => String(version.id)}
                pagination={false}
                scroll={{ x: 680 }}
                dataSource={versions.data}
                columns={[
                  {
                    title: 'Version',
                    key: 'version',
                    render: (_, version) => {
                      const active =
                        String((detail.data?.activeVersion as Json | null)?.id ?? '') ===
                        String(version.id);
                      return (
                        <>
                          v{String(version.version)} {active && <StatusBadge status="active" />}
                        </>
                      );
                    },
                  },
                  { title: 'Model', key: 'model', render: (_, version) => str(version.model) },
                  {
                    title: 'Created',
                    key: 'created',
                    render: (_, version) => formatDate(version.created_at),
                  },
                  {
                    title: 'Prompt preview',
                    key: 'preview',
                    render: (_, version) => str(version.prompt_text).slice(0, 90),
                  },
                  {
                    title: '',
                    key: 'activate',
                    render: (_, version) => {
                      const active =
                        String((detail.data?.activeVersion as Json | null)?.id ?? '') ===
                        String(version.id);
                      return (
                        !active && (
                          <Button
                            onClick={() => activate.mutate(String(version.id))}
                            disabled={activate.isPending}
                          >
                            Activate
                          </Button>
                        )
                      );
                    },
                  },
                ]}
              />
            ) : (
              <EmptyState
                title="No versions"
                description="Create a version to preserve a prompt revision."
              />
            )}
          </section>
          <section className="panel preview-panel">
            <div className="panel-header">
              <h2>Prompt preview</h2>
              <span className="muted-caption">
                Local variable substitution; does not call a model
              </span>
            </div>
            <label>
              Sample variable values
              <Input.TextArea
                className="text-input code-editor"
                value={previewValues}
                onChange={(e) => setPreviewValues(e.target.value)}
              />
            </label>
            <pre className="json-panel">{preview}</pre>
          </section>
          <section className="panel version-panel">
            <div className="panel-header">
              <h2>Execution history</h2>
            </div>
            {executions.isLoading ? (
              <Skeleton active />
            ) : executions.isError ? (
              <ErrorState error={executions.error} />
            ) : executions.data?.length ? (
              <Table<Json>
                className="data-table"
                rowKey={(execution) => String(execution.id)}
                pagination={false}
                scroll={{ x: 900 }}
                dataSource={executions.data}
                columns={[
                  {
                    title: 'Date',
                    key: 'created',
                    render: (_, execution) => formatDate(execution.created_at),
                  },
                  { title: 'Model', key: 'model', render: (_, execution) => str(execution.model) },
                  {
                    title: 'Duration',
                    key: 'duration',
                    render: (_, execution) =>
                      execution.duration_ms ? String(execution.duration_ms) + ' ms' : '—',
                  },
                  {
                    title: 'Generation',
                    key: 'generation',
                    render: (_, execution) => str(execution.generation_run_id),
                  },
                  {
                    title: 'Prompt snapshot',
                    key: 'snapshot',
                    render: (_, execution) => (
                      <Collapse
                        size="small"
                        items={[
                          {
                            key: 'snapshot',
                            label: 'Inspect snapshot',
                            children: (
                              <>
                                <pre className="json-panel">
                                  {str(execution.actual_prompt, 'No prompt snapshot stored')}
                                </pre>
                                <Typography.Text strong>Input variables</Typography.Text>
                                <pre className="json-panel">
                                  {JSON.stringify(execution.input_variables ?? {}, null, 2)}
                                </pre>
                                <Typography.Text strong>Parameters &amp; outcome</Typography.Text>
                                <pre className="json-panel">
                                  {JSON.stringify(execution.parameters ?? {}, null, 2)}
                                </pre>
                                <Typography.Text strong>Usage</Typography.Text>
                                <pre className="json-panel">
                                  {JSON.stringify(
                                    {
                                      tokenUsage: execution.token_usage ?? null,
                                      cost: execution.cost ?? null,
                                      resultReference: execution.result_reference ?? null,
                                    },
                                    null,
                                    2,
                                  )}
                                </pre>
                              </>
                            ),
                          },
                        ]}
                      />
                    ),
                  },
                ]}
              />
            ) : (
              <EmptyState
                title="No executions recorded"
                description="Execution history will appear when generation starts recording prompt snapshots."
              />
            )}
          </section>
        </>
      )}
    </>
  );
}

export function PublicationsPage() {
  const [filter, setFilter] = useState('all');
  const [scheduleValues, setScheduleValues] = useState<Record<string, string>>({});
  const [pendingAction, setPendingAction] = useState<{
    id: string;
    action: 'publish' | 'cancel';
  } | null>(null);
  const [reconciliation, setReconciliation] = useState<
    Record<string, { externalPostId: string; permalink: string; note: string }>
  >({});
  const queryClient = useQueryClient();
  const data = useQuery({
    queryKey: ['distributions'],
    queryFn: () => api<Distribution[]>('/api/v1/publications/distributions?limit=100'),
    refetchInterval: 10_000,
  });
  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['distributions'] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] }),
      queryClient.invalidateQueries({ queryKey: ['calendar-distributions'] }),
    ]);
  };
  const schedule = useMutation({
    mutationFn: (input: { id: string; at: string }) =>
      api<Json>('/api/v1/publications/deliveries/' + input.id + '/schedule', {
        method: 'POST',
        body: JSON.stringify({ scheduledAt: new Date(input.at).toISOString() }),
      }),
    onSuccess: () => void invalidate(),
  });
  const publish = useMutation({
    mutationFn: (id: string) =>
      api<Json>('/api/v1/publications/deliveries/' + id + '/publish-now', { method: 'POST' }),
    onSuccess: () => void invalidate(),
  });
  const cancel = useMutation({
    mutationFn: (id: string) =>
      api<Json>('/api/v1/publications/deliveries/' + id + '/cancel', { method: 'POST' }),
    onSuccess: () => void invalidate(),
  });
  const retry = useMutation({
    mutationFn: (id: string) =>
      api<Json>('/api/v1/publications/deliveries/' + id + '/retry', { method: 'POST' }),
    onSuccess: () => void invalidate(),
  });
  const reconcile = useMutation({
    mutationFn: (input: {
      id: string;
      outcome: 'published' | 'not_published';
      externalPostId?: string;
      permalink?: string;
      note: string;
    }) =>
      api<Json>('/api/v1/publications/deliveries/' + input.id + '/reconcile', {
        method: 'POST',
        body: JSON.stringify({
          outcome: input.outcome,
          externalPostId: input.externalPostId?.trim() || undefined,
          permalink: input.permalink?.trim() || undefined,
          note: input.note.trim(),
        }),
      }),
    onSuccess: () => void invalidate(),
  });
  const all = (data.data ?? []).flatMap((distribution) =>
    (distribution.deliveries ?? []).map((delivery) => ({
      ...delivery,
      contentItemId: distribution.contentItemId,
      contentTitle: distribution.contentTitle,
      contentCaption: distribution.contentCaption,
      coverAssetId: distribution.coverAssetId,
    })),
  );
  const filtered = filter === 'all' ? all : all.filter((delivery) => delivery.status === filter);
  const filters = [
    'all',
    'ready',
    'scheduled',
    'queued',
    'publishing',
    'published',
    'failed',
    'needs_reauth',
    'unknown',
    'cancelled',
  ];
  const sharedError =
    schedule.error || publish.error || cancel.error || retry.error || reconcile.error;
  return (
    <>
      <PageHeader
        title="Publications"
        description="Independent platform deliveries, scheduling and recovery"
      />
      <div className="filter-bar">
        <Segmented className="tabs" value={filter} options={filters} onChange={setFilter} />
      </div>
      <MutationError error={sharedError} />
      {data.isLoading ? (
        <LoadingState rows={3} />
      ) : data.isError ? (
        <ErrorState error={data.error} onRetry={() => void data.refetch()} />
      ) : filtered.length ? (
        <div className="publication-list">
          {filtered.map((delivery) => (
            <article className="publication-row publication-row-expanded" key={String(delivery.id)}>
              <div className="publication-cover">
                {delivery.coverAssetId ? (
                  <img
                    src={'/api/v1/media/assets/' + String(delivery.coverAssetId)}
                    alt={str(delivery.contentTitle, 'Comic cover')}
                    loading="lazy"
                  />
                ) : (
                  <ImageIcon size={20} />
                )}
              </div>
              <div className="publication-main">
                <strong>
                  {delivery.provider.toUpperCase()} ·{' '}
                  {str(delivery.contentTitle, String(delivery.contentItemId).slice(0, 8))}
                </strong>
                <span>{str(delivery.contentCaption, 'No caption')}</span>
                <span>
                  {delivery.scheduledAt
                    ? 'Scheduled ' + formatDate(delivery.scheduledAt)
                    : delivery.publishedAt
                      ? 'Published ' + formatDate(delivery.publishedAt)
                      : 'Created ' + formatDate(delivery.createdAt)}
                </span>
                {delivery.lastError ? (
                  <span className="error-text">{str(delivery.lastError)}</span>
                ) : null}
                {delivery.permalink ? (
                  <a
                    href={String(delivery.permalink)}
                    target="_blank"
                    rel="noreferrer"
                    className="text-link"
                  >
                    <ExternalLink size={12} />
                    Open post
                  </a>
                ) : null}
              </div>
              <StatusBadge status={delivery.status} />
              <div className="publication-controls">
                {['ready', 'scheduled', 'queued'].includes(delivery.status) && (
                  <>
                    <label className="schedule-input">
                      <span>Publish at</span>
                      <Input
                        type="datetime-local"
                        value={
                          scheduleValues[delivery.id] ??
                          (delivery.scheduledAt
                            ? localInputDate(new Date(String(delivery.scheduledAt)))
                            : '')
                        }
                        onChange={(e) =>
                          setScheduleValues((current) => ({
                            ...current,
                            [delivery.id]: e.target.value,
                          }))
                        }
                      />
                    </label>
                    <Button
                      className="secondary-button"
                      disabled={!scheduleValues[delivery.id] || schedule.isPending}
                      onClick={() =>
                        schedule.mutate({ id: delivery.id, at: scheduleValues[delivery.id] })
                      }
                    >
                      Schedule
                    </Button>
                  </>
                )}
                {['ready', 'scheduled', 'queued', 'needs_reauth'].includes(delivery.status) && (
                  <Button
                    className="primary-button"
                    disabled={publish.isPending}
                    onClick={() => setPendingAction({ id: delivery.id, action: 'publish' })}
                  >
                    <Send size={14} />
                    Now
                  </Button>
                )}
                {['failed', 'needs_reauth'].includes(delivery.status) && (
                  <Button
                    className="secondary-button"
                    disabled={retry.isPending}
                    onClick={() => retry.mutate(delivery.id)}
                  >
                    <RotateCcw size={14} />
                    {delivery.status === 'needs_reauth' ? 'Retry after reconnect' : 'Retry'}
                  </Button>
                )}
                {['queued', 'scheduled', 'ready', 'needs_reauth'].includes(delivery.status) && (
                  <Button
                    className="danger-button"
                    disabled={cancel.isPending}
                    onClick={() => setPendingAction({ id: delivery.id, action: 'cancel' })}
                  >
                    Cancel
                  </Button>
                )}
                {pendingAction?.id === delivery.id && (
                  <ConfirmInline
                    title={
                      pendingAction.action === 'publish'
                        ? 'Publish this delivery now?'
                        : 'Cancel this delivery?'
                    }
                    description={
                      pendingAction.action === 'publish'
                        ? 'The provider will receive this post immediately. Check the preview and target account before proceeding.'
                        : 'The selected platform delivery will be cancelled. Other platforms are not affected.'
                    }
                    onCancel={() => setPendingAction(null)}
                    onConfirm={() => {
                      if (pendingAction.action === 'publish') publish.mutate(delivery.id);
                      else cancel.mutate(delivery.id);
                      setPendingAction(null);
                    }}
                    busy={publish.isPending || cancel.isPending}
                    confirmVariant={pendingAction.action === 'publish' ? 'primary' : 'danger'}
                    confirmLabel={
                      pendingAction.action === 'publish' ? 'Publish now' : 'Cancel delivery'
                    }
                  />
                )}
                {delivery.status === 'unknown' && (
                  <>
                    <label className="schedule-input">
                      <span>Provider post ID (required if published)</span>
                      <Input
                        value={reconciliation[delivery.id]?.externalPostId ?? ''}
                        onChange={(e) =>
                          setReconciliation((current) => ({
                            ...current,
                            [delivery.id]: {
                              externalPostId: e.target.value,
                              permalink: current[delivery.id]?.permalink ?? '',
                              note: current[delivery.id]?.note ?? '',
                            },
                          }))
                        }
                        placeholder="Instagram / VK post ID"
                      />
                    </label>
                    <label className="schedule-input">
                      <span>Post permalink (optional)</span>
                      <Input
                        value={reconciliation[delivery.id]?.permalink ?? ''}
                        onChange={(e) =>
                          setReconciliation((current) => ({
                            ...current,
                            [delivery.id]: {
                              externalPostId: current[delivery.id]?.externalPostId ?? '',
                              permalink: e.target.value,
                              note: current[delivery.id]?.note ?? '',
                            },
                          }))
                        }
                        placeholder="https://…"
                      />
                    </label>
                    <label className="schedule-input">
                      <span>Verification note</span>
                      <Input
                        value={reconciliation[delivery.id]?.note ?? ''}
                        onChange={(e) =>
                          setReconciliation((current) => ({
                            ...current,
                            [delivery.id]: {
                              externalPostId: current[delivery.id]?.externalPostId ?? '',
                              permalink: current[delivery.id]?.permalink ?? '',
                              note: e.target.value,
                            },
                          }))
                        }
                        placeholder="How was the outcome checked?"
                      />
                    </label>
                    <Button
                      className="secondary-button"
                      onClick={() =>
                        reconcile.mutate({
                          id: delivery.id,
                          outcome: 'published',
                          ...reconciliation[delivery.id],
                          note: reconciliation[delivery.id]?.note ?? '',
                        })
                      }
                      disabled={
                        reconcile.isPending ||
                        !(reconciliation[delivery.id]?.externalPostId ?? '').trim()
                      }
                    >
                      Confirm published
                    </Button>
                    <Button
                      className="danger-button"
                      onClick={() =>
                        reconcile.mutate({
                          id: delivery.id,
                          outcome: 'not_published',
                          ...reconciliation[delivery.id],
                          note: reconciliation[delivery.id]?.note ?? '',
                        })
                      }
                      disabled={
                        reconcile.isPending ||
                        (reconciliation[delivery.id]?.note ?? '').trim().length < 10
                      }
                    >
                      Confirm not published
                    </Button>
                  </>
                )}
              </div>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState
          title="No deliveries in this view"
          description="Choose another status or create a distribution from ready content."
        />
      )}
    </>
  );
}

export function CalendarPage() {
  const [selectedDay, setSelectedDay] = useState(() => localDateKey(new Date()));
  const [calendarReset, setCalendarReset] = useState(0);
  const [view, setView] = useState<'month' | 'week' | 'day' | 'agenda'>('month');
  const data = useQuery({
    queryKey: ['calendar-distributions'],
    queryFn: () => api<Distribution[]>('/api/v1/publications/distributions?limit=100'),
  });
  const deliveries = (data.data ?? []).flatMap((distribution) =>
    (distribution.deliveries ?? []).map((delivery) => ({
      ...delivery,
      contentItemId: distribution.contentItemId,
      contentTitle: distribution.contentTitle,
      contentCaption: distribution.contentCaption,
      coverAssetId: distribution.coverAssetId,
    })),
  );
  const dated = deliveries.filter((delivery) => delivery.scheduledAt || delivery.publishedAt);
  const selectedDate = new Date(selectedDay + 'T12:00:00');
  const dateForDelivery = (delivery: Delivery) =>
    delivery.scheduledAt ?? delivery.publishedAt ?? delivery.createdAt ?? null;
  const eventsForDay = (day: string) =>
    dated
      .filter((delivery) => {
        const value = dateForDelivery(delivery);
        return value ? localDateKey(new Date(String(value))) === day : false;
      })
      .sort(
        (a, b) =>
          new Date(String(dateForDelivery(a))).getTime() -
          new Date(String(dateForDelivery(b))).getTime(),
      );
  const selectedEvents = eventsForDay(selectedDay);
  const weekOffset = (selectedDate.getDay() + 6) % 7;
  const weekStart = new Date(selectedDate);
  weekStart.setDate(selectedDate.getDate() - weekOffset);
  const weekDays = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(weekStart);
    day.setDate(weekStart.getDate() + index);
    return day;
  });
  const calendarLabel =
    view === 'week'
      ? weekDays[0]?.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) +
        ' – ' +
        weekDays[6]?.toLocaleDateString(undefined, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })
      : view === 'day'
        ? selectedDate.toLocaleDateString(undefined, {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          })
        : 'All publication activity';
  const moveRange = (delta: number) => {
    const next = new Date(selectedDate);
    next.setDate(next.getDate() + delta * (view === 'week' ? 7 : view === 'day' ? 1 : 30));
    setSelectedDay(localDateKey(next));
  };
  const deliveryRow = (delivery: Delivery) => (
    <div className="calendar-delivery-row" key={delivery.id}>
      <div className="publication-cover">
        {delivery.coverAssetId ? (
          <img
            src={'/api/v1/media/assets/' + String(delivery.coverAssetId)}
            alt=""
            loading="lazy"
          />
        ) : (
          <ImageIcon size={18} />
        )}
      </div>
      <div className="publication-main">
        <strong>
          {delivery.provider.toUpperCase()} ·{' '}
          {str(delivery.contentTitle, String(delivery.contentItemId).slice(0, 8))}
        </strong>
        <span>{formatDate(dateForDelivery(delivery))}</span>
        <span>{str(delivery.contentCaption, '')}</span>
      </div>
      <StatusBadge status={delivery.status} />
      {delivery.permalink && (
        <a className="text-link" href={String(delivery.permalink)} target="_blank" rel="noreferrer">
          <ExternalLink size={12} />
          Open
        </a>
      )}
    </div>
  );
  return (
    <>
      <PageHeader
        title="Calendar"
        description="Publication schedule in your local timezone"
        action={
          view !== 'month' && (
            <div className="calendar-nav">
              <Button
                className="icon-button"
                onClick={() => moveRange(-1)}
                aria-label="Previous period"
              >
                <ArrowLeft size={16} />
              </Button>
              <strong>{calendarLabel}</strong>
              <Button className="icon-button" onClick={() => moveRange(1)} aria-label="Next period">
                <ArrowRight size={16} />
              </Button>
            </div>
          )
        }
      />
      <div className="calendar-toolbar">
        <Segmented
          className="tabs"
          value={view}
          options={['month', 'week', 'day', 'agenda']}
          onChange={(value) => setView(value as typeof view)}
        />
        <Button
          className="secondary-button"
          onClick={() => {
            setSelectedDay(localDateKey(new Date()));
            setCalendarReset((value) => value + 1);
          }}
        >
          {'Today'}
        </Button>
      </div>
      {data.isLoading ? (
        <LoadingState rows={2} />
      ) : data.isError ? (
        <ErrorState error={data.error} onRetry={() => void data.refetch()} />
      ) : (
        <>
          {view === 'month' && (
            <Calendar
              key={calendarReset}
              className="calendar-ant"
              onPanelChange={(date) => setSelectedDay(date.format('YYYY-MM-DD'))}
              cellRender={(current, info) =>
                info.type === 'date' ? (
                  <>
                    {info.originNode}
                    <div className="calendar-event-list">
                      {eventsForDay(current.format('YYYY-MM-DD'))
                        .slice(0, 3)
                        .map((event) => (
                          <Tag
                            key={event.id}
                            color={
                              statusTone(event.status) === 'neutral'
                                ? 'default'
                                : statusTone(event.status)
                            }
                          >
                            {event.provider}
                          </Tag>
                        ))}
                    </div>
                  </>
                ) : (
                  info.originNode
                )
              }
              onSelect={(date) => setSelectedDay(date.format('YYYY-MM-DD'))}
            />
          )}
          {view === 'week' && (
            <section className="week-calendar-grid">
              {weekDays.map((date) => {
                const key = localDateKey(date);
                const events = eventsForDay(key);
                return (
                  <Button
                    className={'week-day-column' + (key === selectedDay ? ' selected' : '')}
                    key={key}
                    onClick={() => setSelectedDay(key)}
                  >
                    <span>{date.toLocaleDateString(undefined, { weekday: 'short' })}</span>
                    <strong>{date.getDate()}</strong>
                    <small>{events.length} deliveries</small>
                    {events.map((event) => (
                      <div className={'week-event ' + statusTone(event.status)} key={event.id}>
                        <b>{event.provider.toUpperCase()}</b>
                        <span>{str(event.contentTitle, 'Untitled')}</span>
                        <small>{formatDate(dateForDelivery(event))}</small>
                      </div>
                    ))}
                  </Button>
                );
              })}
            </section>
          )}
          {view === 'day' && (
            <section className="panel calendar-day-panel">
              <div className="panel-header">
                <h2>
                  {selectedDate.toLocaleDateString(undefined, {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                  })}
                </h2>
                <span className="muted-caption">{selectedEvents.length} deliveries</span>
              </div>
              {selectedEvents.length ? (
                selectedEvents.map(deliveryRow)
              ) : (
                <EmptyState
                  title="No deliveries on this day"
                  description="Scheduled and published deliveries will appear here."
                />
              )}
            </section>
          )}
          {view === 'agenda' && (
            <section className="panel agenda-panel">
              <div className="panel-header">
                <h2>All dated deliveries</h2>
                <span className="muted-caption">{dated.length} entries</span>
              </div>
              {dated.length ? (
                dated
                  .slice()
                  .sort(
                    (a, b) =>
                      new Date(String(dateForDelivery(a))).getTime() -
                      new Date(String(dateForDelivery(b))).getTime(),
                  )
                  .map(deliveryRow)
              ) : (
                <EmptyState
                  title="No scheduled or published deliveries"
                  description="They will appear here as soon as a delivery receives a date."
                />
              )}
            </section>
          )}
          {view === 'month' && (
            <section className="panel calendar-day-panel">
              <div className="panel-header">
                <h2>
                  {selectedDate.toLocaleDateString(undefined, {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                  })}
                </h2>
                <span className="muted-caption">{selectedEvents.length} deliveries</span>
              </div>
              {selectedEvents.length ? (
                selectedEvents.map(deliveryRow)
              ) : (
                <EmptyState
                  title="No deliveries on this day"
                  description="Scheduled and published deliveries will appear here."
                />
              )}
            </section>
          )}
        </>
      )}
      {data.data && (
        <p className="muted-caption calendar-footnote">
          The calendar currently shows the latest 100 publication distributions returned by the API.
        </p>
      )}
    </>
  );
}
const permissionLabels: Record<string, string> = {
  instagram_basic: 'Basic profile',
  instagram_content_publish: 'Publish content',
  instagram_manage_comments: 'Manage comments',
  instagram_manage_events: 'Manage events',
  instagram_manage_insights: 'View insights',
  instagram_manage_messages: 'Manage messages',
  public_profile: 'Public profile',
};
const displayPermission = (scope: string) =>
  permissionLabels[scope] ??
  scope.replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

export function ConnectionsPage() {
  const [oauthMessage, setOauthMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  useEffect(() => {
    const result = searchParams.get('oauth');
    if (!result) return;
    const provider = searchParams.get('provider')?.toUpperCase() ?? 'SOCIAL';
    setOauthMessage(
      result === 'connected'
        ? { type: 'success', text: provider + ' account connected successfully.' }
        : {
            type: 'error',
            text:
              provider +
              ' connection was not completed. Check the provider permissions and try again.',
          },
    );
    if (result === 'connected') void queryClient.invalidateQueries({ queryKey: ['connections'] });
    const next = new URLSearchParams(searchParams);
    next.delete('oauth');
    next.delete('provider');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams, queryClient]);

  const connections = useQuery({
    queryKey: ['connections'],
    queryFn: () => api<Json[]>('/api/v1/connections'),
  });
  const connect = useMutation({
    mutationFn: async (input: { provider: string; replace: boolean }) =>
      api<{ authorizationUrl: string }>(
        '/api/v1/connections/' +
          input.provider +
          '/oauth/start' +
          (input.replace ? '?replace=true' : ''),
        { method: 'POST' },
      ),
    onSuccess: (result) => {
      window.location.assign(result.authorizationUrl);
    },
  });
  const disconnect = useMutation({
    mutationFn: (provider: string) =>
      api<Json>('/api/v1/connections/' + provider, { method: 'DELETE' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['connections'] }),
  });
  const refreshPermissions = useMutation({
    mutationFn: () =>
      api<Json>('/api/v1/connections/instagram/permissions/refresh', { method: 'POST' }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['connections'] }),
  });
  const actionError = connect.error ?? disconnect.error ?? refreshPermissions.error;

  const providers = [
    {
      key: 'instagram',
      name: 'Instagram',
      description: 'Instagram professional account',
      Icon: SiInstagram,
      color: '#E4405F',
    },
    { key: 'vk', name: 'VK', description: 'VK community', Icon: SiVk, color: '#0077FF' },
  ];

  return (
    <>
      <PageHeader title="Connections" description="Manage the channels that receive your comics." />
      {oauthMessage && (
        <Alert
          showIcon
          type={oauthMessage.type}
          message={oauthMessage.text}
          closable
          onClose={() => setOauthMessage(null)}
          style={{ marginBottom: 16 }}
        />
      )}
      {actionError && (
        <Alert
          showIcon
          type="error"
          message="Action failed"
          description={actionError instanceof Error ? actionError.message : 'Unexpected error'}
          style={{ marginBottom: 16 }}
        />
      )}

      {connections.isLoading ? (
        <Card>
          <Skeleton active paragraph={{ rows: 4 }} />
        </Card>
      ) : connections.isError ? (
        <Alert
          showIcon
          type="error"
          message="Unable to load connections"
          description={
            connections.error instanceof Error ? connections.error.message : 'Unexpected API error'
          }
          action={
            <Button size="small" onClick={() => void connections.refetch()}>
              Try again
            </Button>
          }
        />
      ) : (
        <Space direction="vertical" size={16} style={{ display: 'flex' }}>
          {providers.map(({ key, name, description, Icon, color }) => {
            const connection = connections.data?.find((item) => item.provider === key);
            const scopes = Array.isArray(connection?.scopes)
              ? connection.scopes.filter((scope): scope is string => typeof scope === 'string')
              : [];
            const connected = Boolean(connection);
            const status = str(connection?.status, 'disconnected');
            const badgeStatus: 'success' | 'error' | 'warning' | 'default' = !connected
              ? 'default'
              : statusTone(status) === 'error'
                ? 'error'
                : statusTone(status) === 'warning'
                  ? 'warning'
                  : 'success';
            const isRefreshing = key === 'instagram' && refreshPermissions.isPending;
            return (
              <Card key={key} className="antd-connection-card" styles={{ body: { padding: 24 } }}>
                <Space direction="vertical" size={20} style={{ display: 'flex' }}>
                  <Space
                    align="center"
                    size={14}
                    style={{ width: '100%', justifyContent: 'space-between' }}
                  >
                    <Space align="center" size={14} style={{ minWidth: 0 }}>
                      <div className="antd-provider-logo" style={{ color }}>
                        <Icon size={28} title={name} />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <Typography.Title level={4} style={{ margin: 0 }}>
                          {name}
                        </Typography.Title>
                        <Typography.Text type="secondary">
                          {connected ? str(connection?.displayName) : description}
                        </Typography.Text>
                      </div>
                    </Space>
                    <Badge
                      status={badgeStatus}
                      text={connected ? status.replaceAll('_', ' ') : 'Not connected'}
                    />
                  </Space>

                  {connected ? (
                    <>
                      <Descriptions
                        size="small"
                        column={{ xs: 1, sm: 2, lg: 4 }}
                        layout="vertical"
                        items={[
                          {
                            key: 'id',
                            label: 'Account ID',
                            children: (
                              <Typography.Text copyable={{ text: str(connection?.externalId, '') }}>
                                {str(connection?.externalId)}
                              </Typography.Text>
                            ),
                          },
                          {
                            key: 'connected',
                            label: 'Connected',
                            children: formatDate(connection?.connectedAt),
                          },
                          {
                            key: 'expires',
                            label: 'Token expires',
                            children: connection?.tokenExpiresAt
                              ? formatDate(connection.tokenExpiresAt)
                              : 'No expiry reported',
                          },
                          {
                            key: 'checked',
                            label: 'Last checked',
                            children: formatDate(connection?.lastValidatedAt),
                          },
                        ]}
                      />
                      <Divider style={{ margin: '0' }} />
                      <Space direction="vertical" size={10} style={{ display: 'flex' }}>
                        <Space align="center" wrap>
                          <Typography.Text strong>Granted permissions</Typography.Text>
                          <Tag>
                            {scopes.length} {scopes.length === 1 ? 'permission' : 'permissions'}
                          </Tag>
                        </Space>
                        {scopes.length ? (
                          <Space wrap size={[8, 8]}>
                            {scopes.map((scope) => (
                              <Tag key={scope} title={scope} className="antd-permission-tag">
                                {displayPermission(scope)}
                              </Tag>
                            ))}
                          </Space>
                        ) : (
                          <Alert
                            type="warning"
                            showIcon
                            message="Meta did not return this token’s permissions"
                            description="Use Refresh permissions to check the saved token again."
                          />
                        )}
                      </Space>
                    </>
                  ) : (
                    <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
                      {key === 'instagram'
                        ? 'Connect an Instagram professional account to publish comics and read post insights.'
                        : 'Connect a VK community to make it available as a publishing destination.'}
                    </Typography.Paragraph>
                  )}

                  <Divider style={{ margin: '0' }} />
                  <Space wrap size={8}>
                    <Button
                      type="primary"
                      loading={connect.isPending}
                      onClick={() => connect.mutate({ provider: key, replace: connected })}
                    >
                      {connected ? 'Reconnect account' : 'Connect account'}
                    </Button>
                    {key === 'instagram' && connected && (
                      <Button loading={isRefreshing} onClick={() => refreshPermissions.mutate()}>
                        Refresh permissions
                      </Button>
                    )}
                    {connected && (
                      <Popconfirm
                        title={'Disconnect ' + name + '?'}
                        description="Stored credentials will be removed. Pending deliveries may need the account to be reconnected."
                        okText="Disconnect"
                        cancelText="Keep account"
                        okButtonProps={{ danger: true, loading: disconnect.isPending }}
                        onConfirm={() => disconnect.mutate(key)}
                      >
                        <Button
                          danger
                          type="text"
                          loading={disconnect.isPending && disconnect.variables === key}
                        >
                          Disconnect
                        </Button>
                      </Popconfirm>
                    )}
                  </Space>
                </Space>
              </Card>
            );
          })}
        </Space>
      )}
    </>
  );
}

function BarList({ rows, labelKey = 'status' }: { rows: Json[]; labelKey?: string }) {
  const maximum = Math.max(1, ...rows.map((row) => num(row.count)));
  return (
    <div className="bar-list">
      {rows.length ? (
        rows.map((row) => (
          <div className="bar-row" key={String(row[labelKey])}>
            <div>
              <span>{str(row[labelKey])}</span>
              <strong>{num(row.count)}</strong>
            </div>
            <div className="bar-track">
              <span style={{ width: (num(row.count) / maximum) * 100 + '%' }} />
            </div>
          </div>
        ))
      ) : (
        <EmptyState title="No data" description="No records were found for this period." />
      )}
    </div>
  );
}

export function AnalyticsPage() {
  const [from, setFrom] = useState(() =>
    localInputDate(new Date(Date.now() - 30 * 86_400_000)).slice(0, 10),
  );
  const [to, setTo] = useState(() => localInputDate(new Date()).slice(0, 10));
  const query =
    '?from=' +
    encodeURIComponent(new Date(from + 'T00:00:00').toISOString()) +
    '&to=' +
    encodeURIComponent(new Date(to + 'T23:59:59').toISOString());
  const analytics = useQuery({
    queryKey: ['analytics-overview', from, to],
    queryFn: () => api<Json>('/api/v1/analytics/overview' + query),
    enabled: Boolean(from && to),
  });
  const generation = useQuery({
    queryKey: ['analytics-generation', from, to],
    queryFn: () => api<Json>('/api/v1/analytics/generation' + query),
    enabled: Boolean(from && to),
  });
  const publications = useQuery({
    queryKey: ['analytics-publications', from, to],
    queryFn: () => api<Json>('/api/v1/analytics/publications' + query),
    enabled: Boolean(from && to),
  });
  return (
    <>
      <PageHeader
        title="Analytics"
        description="Operational metrics from persisted production and publication records"
      />
      <div className="filter-bar analytics-range">
        <label>
          From
          <Input
            className="text-input"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label>
          To
          <Input
            className="text-input"
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
      </div>
      {analytics.isLoading || generation.isLoading || publications.isLoading ? (
        <LoadingState rows={4} />
      ) : analytics.isError ? (
        <ErrorState error={analytics.error} onRetry={() => void analytics.refetch()} />
      ) : (
        <>
          <section className="kpi-grid analytics-kpis">
            <Card className="stat-card">
              <span>Content created</span>
              <strong>{num(analytics.data?.contentCreated)}</strong>
            </Card>
            <Card className="stat-card">
              <span>Generations</span>
              <strong>{num(analytics.data?.generations)}</strong>
            </Card>
            <Card className="stat-card">
              <span>Deliveries</span>
              <strong>{num(analytics.data?.deliveries)}</strong>
            </Card>
            <Card className="stat-card">
              <span>Average generation</span>
              <strong>{Number(generation.data?.averageDurationSeconds ?? 0).toFixed(1)}s</strong>
            </Card>
          </section>
          <section className="analytics-grid">
            <div className="panel">
              <div className="panel-header">
                <h2>Generation statuses</h2>
              </div>
              <BarList rows={list(generation.data?.statuses)} />
            </div>
            <div className="panel">
              <div className="panel-header">
                <h2>Publication statuses</h2>
              </div>
              <BarList rows={list(publications.data?.statuses)} />
            </div>
            <div className="panel">
              <div className="panel-header">
                <h2>Publications by platform</h2>
              </div>
              <BarList rows={list(publications.data?.providers)} labelKey="provider" />
            </div>
          </section>
          {generation.isError && <ErrorState error={generation.error} />}
          {publications.isError && <ErrorState error={publications.error} />}
        </>
      )}
      <p className="muted-caption">
        Only metrics available from the connected providers and stored operational records are
        shown. Social reach and engagement are not inferred.
      </p>
    </>
  );
}

export function ActivityPage() {
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const activity = useQuery({
    queryKey: ['activity', category, search],
    queryFn: () =>
      api<Json[]>(
        '/api/v1/activity?limit=100&category=' +
          encodeURIComponent(category) +
          '&search=' +
          encodeURIComponent(search),
      ),
  });
  return (
    <>
      <PageHeader title="Activity" description="Audit and operational event history" />
      <div className="filter-bar">
        <Select
          className="text-input"
          value={category}
          onChange={setCategory}
          options={[
            { value: '', label: 'All categories' },
            { value: 'generation_run', label: 'Generation' },
            { value: 'publication_delivery', label: 'Publishing' },
            { value: 'prompt', label: 'Prompts' },
            { value: 'content', label: 'Content' },
            { value: 'system', label: 'System' },
          ]}
        />
        <Input
          className="text-input"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search activity"
        />
      </div>
      {activity.isLoading ? (
        <LoadingState rows={3} />
      ) : activity.isError ? (
        <ErrorState error={activity.error} onRetry={() => void activity.refetch()} />
      ) : activity.data?.length ? (
        <div className="timeline activity-timeline">
          {activity.data.map((event) => (
            <div className="timeline-item" key={String(event.id)}>
              <span className="timeline-dot" />
              <div>
                <strong>{str(event.event_type)}</strong>
                <span>
                  {formatDate(event.created_at)} · {str(event.subject_type)}{' '}
                  {str(event.subject_id, '')}
                </span>
                <pre>{JSON.stringify(event.metadata ?? {}, null, 2)}</pre>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          title="No matching events"
          description="Try clearing the category or search filters."
        />
      )}
    </>
  );
}

interface ScheduleSettings {
  timezone: string;
  activeDays: number[];
  windowStart: string;
  windowEnd: string;
  dailyQuota: number;
  paused: boolean;
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const publicationPreferences = useQuery({
    queryKey: ['publication-preferences'],
    queryFn: () =>
      api<{ defaultProviders: string[]; updatedAt: string | null }>('/api/v1/settings/preferences'),
  });
  const [defaultProviders, setDefaultProviders] = useState<string[]>(['instagram', 'vk']);
  useEffect(() => {
    if (publicationPreferences.data)
      setDefaultProviders(publicationPreferences.data.defaultProviders);
  }, [publicationPreferences.data]);
  const publicationPreferencesMutation = useMutation({
    mutationFn: (providers: string[]) =>
      api<{ defaultProviders: string[]; updatedAt: string | null }>(
        '/api/v1/settings/preferences',
        { method: 'PATCH', body: JSON.stringify({ defaultProviders: providers }) },
      ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['publication-preferences'] });
    },
  });
  const schedule = useQuery({
    queryKey: ['schedule-settings'],
    queryFn: () => api<ScheduleSettings>('/api/v1/schedule/settings'),
  });
  const status = useQuery({
    queryKey: ['schedule-status'],
    queryFn: () => api<Json>('/api/v1/schedule/status'),
    refetchInterval: 30_000,
  });
  const health = useQuery({
    queryKey: ['settings-health'],
    queryFn: () => api<Json>('/api/v1/dashboard/health'),
    refetchInterval: 30_000,
  });
  const [form, setForm] = useState<ScheduleSettings | null>(null);
  useEffect(() => {
    if (schedule.data) setForm(schedule.data);
  }, [schedule.data]);
  const mutation = useMutation({
    mutationFn: (body: ScheduleSettings) =>
      api<ScheduleSettings>('/api/v1/schedule/settings', {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['schedule-settings'] }),
        queryClient.invalidateQueries({ queryKey: ['schedule-status'] }),
      ]);
    },
  });
  const resetCounter = useMutation({
    mutationFn: () =>
      api<{ date: string; reset: number }>('/api/v1/schedule/reset-counter', {
        method: 'POST',
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['schedule-status'] });
    },
  });
  const update = (patch: Partial<ScheduleSettings>) =>
    setForm((current) => (current ? { ...current, ...patch } : current));
  if (schedule.isLoading) return <LoadingState rows={2} />;
  if (schedule.isError)
    return <ErrorState error={schedule.error} onRetry={() => void schedule.refetch()} />;
  if (!form)
    return (
      <EmptyState
        title="Schedule settings unavailable"
        description="The backend returned no generation schedule configuration."
        action={
          <Button className="secondary-button" onClick={() => void schedule.refetch()}>
            Reload settings
          </Button>
        }
      />
    );
  const days = [
    { id: 1, label: 'Mon' },
    { id: 2, label: 'Tue' },
    { id: 3, label: 'Wed' },
    { id: 4, label: 'Thu' },
    { id: 5, label: 'Fri' },
    { id: 6, label: 'Sat' },
    { id: 7, label: 'Sun' },
  ];
  return (
    <>
      <PageHeader
        title="Settings"
        description="Generation operating window and system configuration"
      />
      <div className="settings-grid">
        <section className="panel settings-form">
          <h2>Generation schedule</h2>
          <label>
            Timezone
            <Input
              className="text-input"
              value={form.timezone}
              onChange={(e) => update({ timezone: e.target.value })}
              placeholder="Europe/Moscow"
            />
          </label>
          <div className="editor-row">
            <label>
              Window starts
              <Input
                className="text-input"
                type="time"
                value={form.windowStart}
                onChange={(e) => update({ windowStart: e.target.value })}
              />
            </label>
            <label>
              Window ends
              <Input
                className="text-input"
                type="time"
                value={form.windowEnd}
                onChange={(e) => update({ windowEnd: e.target.value })}
              />
            </label>
          </div>
          <label>
            Daily generation quota
            <InputNumber
              className="text-input"
              min={1}
              max={24}
              value={form.dailyQuota}
              onChange={(value) => update({ dailyQuota: value ?? 0 })}
            />
          </label>
          <div>
            <span className="field-label">Active days</span>
            <Checkbox.Group
              className="day-picker"
              options={days.map((day) => ({ label: day.label, value: day.id }))}
              value={form.activeDays}
              onChange={(values) =>
                update({
                  activeDays: values
                    .filter((value): value is number => typeof value === 'number')
                    .sort(),
                })
              }
            />
          </div>
          <div className="toggle-row">
            <div>
              <strong>Pause generation</strong>
              <span>Stop scheduled generation runs</span>
            </div>
            <Switch checked={form.paused} onChange={(paused) => update({ paused })} />
          </div>
          <MutationError error={mutation.error} />
          <div className="card-actions">
            <Button className="secondary-button" onClick={() => setForm(schedule.data ?? null)}>
              Reset
            </Button>
            <Button
              className="primary-button"
              disabled={mutation.isPending || !form.activeDays.length}
              onClick={() => mutation.mutate(form)}
            >
              <Save size={15} />
              {mutation.isPending ? 'Saving…' : 'Save settings'}
            </Button>
          </div>
          {status.isError ? (
            <ErrorState error={status.error} onRetry={() => void status.refetch()} />
          ) : (
            status.data && (
              <div className="schedule-status">
                <div className="schedule-status-heading">
                  <strong>Scheduler runtime</strong>
                  <StatusBadge
                    status={
                      status.data.enabled === false
                        ? 'disabled'
                        : status.data.paused
                          ? 'paused'
                          : status.data.activeToday
                            ? 'active'
                            : 'inactive'
                    }
                  />
                </div>
                {status.data.enabled === false && (
                  <span className="error-text">
                    Generation scheduler is disabled by GENERATION_SCHEDULER_ENABLED in the server
                    environment. Database settings cannot override this safety switch.
                  </span>
                )}
                {status.data.paused === true && (
                  <span>Generation is manually paused in the schedule settings.</span>
                )}
                <strong>Today</strong>
                <span>
                  {str(status.data.localDate)} · {str(status.data.localTime)} (
                  {str(status.data.timezone, form.timezone)})
                </span>
                <span>
                  {num(status.data.used)} / {num(status.data.dailyQuota)} generated ·{' '}
                  {num(status.data.remaining)} remaining
                </span>
                <span>
                  Next generation slot:{' '}
                  {status.data.enabled === false || status.data.paused === true
                    ? 'Not active'
                    : str(status.data.nextSlotLocalTime, 'No further slot today')}
                </span>
                <MutationError error={resetCounter.error} />
                <Popconfirm
                  title="Reset today's generation counter?"
                  description="This clears the quota usage recorded for today."
                  okText="Reset counter"
                  cancelText="Cancel"
                  onConfirm={() => resetCounter.mutate()}
                >
                  <Button
                    className="secondary-button"
                    loading={resetCounter.isPending}
                    disabled={resetCounter.isPending}
                  >
                    Reset today's counter
                  </Button>
                </Popconfirm>
              </div>
            )
          )}
        </section>
        <section className="panel settings-form">
          <div>
            <h2>Publishing defaults</h2>
            <p className="muted-caption">
              Choose the social channels that receive newly generated comics after quality review.
              Existing distributions are not changed.
            </p>
          </div>
          {publicationPreferences.isLoading ? (
            <Skeleton active paragraph={false} />
          ) : publicationPreferences.isError ? (
            <ErrorState
              error={publicationPreferences.error}
              onRetry={() => void publicationPreferences.refetch()}
            />
          ) : (
            <>
              <div className="provider-setting">
                <Checkbox
                  checked={defaultProviders.includes('instagram')}
                  onChange={(event) =>
                    setDefaultProviders((current) =>
                      event.target.checked
                        ? [...current, 'instagram']
                        : current.filter((value) => value !== 'instagram'),
                    )
                  }
                >
                  Instagram
                </Checkbox>
                <span>
                  <strong>Instagram</strong>
                  <small>Publish to the connected Instagram professional account.</small>
                </span>
              </div>
              <div className="provider-setting">
                <Checkbox
                  checked={defaultProviders.includes('vk')}
                  onChange={(event) =>
                    setDefaultProviders((current) =>
                      event.target.checked
                        ? [...current, 'vk']
                        : current.filter((value) => value !== 'vk'),
                    )
                  }
                >
                  VK
                </Checkbox>
                <span>
                  <strong>VK</strong>
                  <small>Publish to the connected VK destination.</small>
                </span>
              </div>
              <MutationError error={publicationPreferencesMutation.error} />
              <div className="card-actions">
                <Button
                  className="secondary-button"
                  onClick={() =>
                    setDefaultProviders(
                      publicationPreferences.data?.defaultProviders ?? ['instagram', 'vk'],
                    )
                  }
                >
                  Reset
                </Button>
                <Button
                  className="primary-button"
                  disabled={
                    !defaultProviders.length ||
                    publicationPreferencesMutation.isPending ||
                    JSON.stringify(defaultProviders.slice().sort()) ===
                      JSON.stringify(
                        (publicationPreferences.data?.defaultProviders ?? ['instagram', 'vk'])
                          .slice()
                          .sort(),
                      )
                  }
                  onClick={() => publicationPreferencesMutation.mutate(defaultProviders)}
                >
                  <Save size={15} />
                  {publicationPreferencesMutation.isPending
                    ? 'Saving…'
                    : 'Save publishing defaults'}
                </Button>
              </div>
              {!defaultProviders.length && (
                <span className="error-text">Select at least one destination.</span>
              )}
              <span className="muted-caption">
                Unconnected selected accounts remain visible as deliveries requiring account
                connection. You can connect them in Connections and retry.
              </span>
            </>
          )}
        </section>
        <section className="panel settings-form">
          <h2>System health</h2>
          {health.isLoading ? (
            <Skeleton active paragraph={false} />
          ) : health.isError ? (
            <ErrorState error={health.error} />
          ) : (
            <>
              <HealthRow label="Backend" value={str(health.data?.status)} />
              <HealthRow
                label="Database"
                value={str((health.data?.checks as Json | undefined)?.database)}
              />
              <HealthRow
                label="Redis"
                value={str((health.data?.checks as Json | undefined)?.redis)}
              />
              <HealthRow
                label="Outbox"
                value={
                  String(num((health.data?.workers as Json | undefined)?.pendingOutbox)) +
                  ' pending'
                }
              />
            </>
          )}
        </section>
      </div>
    </>
  );
}
