import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Badge, Button, Card, Col, Descriptions, Divider, Empty, Image, Input, Popconfirm, Rate, Radio, Row, Select, Space, Spin, Steps, Switch, Table, Tag, Timeline, Typography, message } from 'antd';
import { api } from './api';

type Data = Record<string, unknown>;
type StageId = 'idea_generation' | 'story_development' | 'editorial_review' | 'image_generation';
type Run = Data & { id: string; status: string; currentStage: string; brief: string; createdAt: string };
type Settings = { enabledStages: Record<StageId, boolean> };
type Content = Data & { id: string; title: string; rating?: number | null; rating_feedback?: string | null; slides?: Data[] };
type TextProvider = 'replicate' | 'openrouter';
type TextModel = { id: string; name: string };
type TextModelPage = { models: TextModel[]; nextPage: string | null };
type StorySourceMode = 'manual' | 'ficbook';
type FicbookWork = Data & { id: string; title: string; url: string; author: string | null; sizeCategory: string | null; tags: string[] };
type FicbookRandomResponse = {
  item: FicbookWork;
  stats: { attempts: number; skippedByExcludedTags: number; skippedByOtherFilters: number };
};
type FicbookSearchResponse = {
  items: FicbookWork[];
  stats: { pagesScanned: number; cardsScanned: number; skippedByExcludedTags: number; skippedByOtherFilters: number; duplicates: number; hasMore: boolean };
};

const definitions: Array<{ id: StageId; label: string; role: string; description: string }> = [
  { id: 'idea_generation', label: '1. Идея', role: 'Idea Generator', description: 'Придумывает оригинальную жизненную социальную тему.' },
  { id: 'story_development', label: '2. Сценарий', role: 'Story Developer', description: 'Разворачивает идею в цельный сюжет на 3–6 слайдов, ровно две панели в каждом.' },
  { id: 'editorial_review', label: '3. Редактура и промпты', role: 'Chief Editor + Prompt Engineer', description: 'Проверяет и улучшает историю, затем создаёт промпты для каждого слайда.' },
  { id: 'image_generation', label: '4. Изображения', role: 'Kling via Replicate', description: 'Генерирует слайды только после ручного подтверждения.' },
];

const object = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
const array = (value: unknown): Data[] => Array.isArray(value) ? value as Data[] : [];
const text = (value: unknown, fallback = '—'): string => typeof value === 'string' && value.trim() ? value : fallback;
const date = (value: unknown) => value ? new Date(String(value)).toLocaleString() : '—';
const color = (status: string) => status === 'ready' || status === 'completed' ? 'success' : status === 'failed' || status === 'qa_failed' ? 'error' : status === 'awaiting_approval' ? 'processing' : status === 'paused' ? 'warning' : 'default';

function JsonView({ value }: { value: unknown }) {
  return <pre style={{ margin: 0, padding: 14, maxHeight: 420, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', borderRadius: 6, background: '#0d0f12', color: '#d8dce2', fontSize: 12, lineHeight: 1.55 }}>{JSON.stringify(value, null, 2)}</pre>;
}

function StageOutputView({ input, value, status }: { input: unknown; value: unknown; status: string }) {
  const rawResponseRef = useRef<HTMLPreElement | null>(null);
  const { rawModelResponse, serverExtracted, validationErrors, ...resultSummary } = object(value);
  const modelRequest = object(input).modelRequest ?? input;
  const extracted = serverExtracted ?? (Object.keys(resultSummary).length ? resultSummary : undefined);

  useEffect(() => {
    const element = rawResponseRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [rawModelResponse]);
  return <Row gutter={[8, 8]} style={{ marginTop: 8 }}>
    <Col xs={24} lg={8}>
      <Card size="small" title="Запрос модели" styles={{ body: { padding: 8 } }}>
        <JsonView value={modelRequest}/>
      </Card>
    </Col>
    <Col xs={24} lg={8}>
      <Card size="small" title="RAW-ответ модели" styles={{ body: { padding: 8 } }}>
        {rawModelResponse === undefined
          ? <Typography.Text type="secondary">{status === 'started' ? 'Ожидание ответа модели…' : 'Провайдер не передал текст ответа'}</Typography.Text>
          : typeof rawModelResponse === 'string'
            ? <pre ref={rawResponseRef} style={{ margin: 0, maxHeight: 420, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: '#d8dce2', fontSize: 12, lineHeight: 1.55 }}>{rawModelResponse}</pre>
            : <JsonView value={rawModelResponse}/>}
      </Card>
    </Col>
    <Col xs={24} lg={8}>
      <Card size="small" title="Извлечено сервером" styles={{ body: { padding: 8 } }}>
        {extracted === undefined
          ? <Typography.Text type="secondary">JSON ещё не извлечён</Typography.Text>
          : <JsonView value={extracted}/>}
        {Array.isArray(validationErrors) && validationErrors.length > 0 && <>
          <Typography.Text type="danger">Ошибки валидации</Typography.Text>
          <JsonView value={validationErrors}/>
        </>}
      </Card>
    </Col>
  </Row>;
}

export function ProductionPage() {
  const client = useQueryClient();
  const [selectedId, setSelectedId] = useState('');
  const [brief, setBrief] = useState('Придумай случайную оригинальную социальную историю с сильным эмоциональным эффектом. Самостоятельно выбери жизненную тему, конфликт и тон.');
  const [sourceMode, setSourceMode] = useState<StorySourceMode>('manual');
  const [sourceBrief, setSourceBrief] = useState('Адаптируй сюжет фанфика в комикс. Сохрани важных персонажей, их отношения, место действия, ключевые события, центральный конфликт и эмоциональную дугу. Сожми историю до 3–6 слайдов, а реплики сформулируй своими словами.');
  const [ficbookQuery, setFicbookQuery] = useState('');
  const [ficbookExcludeTags, setFicbookExcludeTags] = useState<string[]>([]);
  const [ficbookIncludeTags, setFicbookIncludeTags] = useState<string[]>([]);
  const [ficbookSizeCategories, setFicbookSizeCategories] = useState<string[]>([]);
  const [selectedFicbookId, setSelectedFicbookId] = useState('');
  const [randomFicbook, setRandomFicbook] = useState<FicbookWork | null>(null);
  const [textProvider, setTextProvider] = useState<TextProvider>('openrouter');
  const [textModel, setTextModel] = useState('');
  const [modelSearch, setModelSearch] = useState('');
  const [debouncedModelSearch, setDebouncedModelSearch] = useState('');
  const [rating, setRating] = useState(0);
  const [feedback, setFeedback] = useState('');
  const [messageApi, contextHolder] = message.useMessage();

  const runs = useQuery({ queryKey: ['runs'], queryFn: () => api<Run[]>('/api/v1/production/runs?limit=50'), refetchInterval: 3000 });
  useEffect(() => {
    const timeout = setTimeout(() => setDebouncedModelSearch(modelSearch.trim()), 300);
    return () => clearTimeout(timeout);
  }, [modelSearch]);
  const modelSearchParam = debouncedModelSearch
    ? '&search=' + encodeURIComponent(debouncedModelSearch)
    : '';
  const replicateModels = useQuery({
    queryKey: ['text-models', 'replicate', debouncedModelSearch],
    queryFn: () => api<TextModelPage>('/api/v1/production/text-models?provider=replicate' + modelSearchParam),
    enabled: debouncedModelSearch.length >= 2,
    staleTime: 300_000,
  });
  const openRouterModels = useQuery({
    queryKey: ['text-models', 'openrouter', debouncedModelSearch],
    queryFn: () => api<TextModelPage>('/api/v1/production/text-models?provider=openrouter' + modelSearchParam),
    staleTime: 300_000,
  });
  const settings = useQuery({ queryKey: ['pipeline-settings'], queryFn: () => api<Settings>('/api/v1/production/pipeline-settings'), refetchInterval: 15000 });
  const schedule = useQuery({ queryKey: ['schedule-status'], queryFn: () => api<Data>('/api/v1/schedule/status'), refetchInterval: 15000 });
  useEffect(() => { if (!selectedId && runs.data?.[0]?.id) setSelectedId(runs.data[0].id); }, [runs.data, selectedId]);

  const detail = useQuery({ queryKey: ['run-detail', selectedId], queryFn: () => api<Data>('/api/v1/production/runs/' + selectedId), enabled: !!selectedId, refetchInterval: (query) => query.state.data?.status === 'running' ? 1000 : 2500 });
  const run = detail.data;
  const contentId = typeof run?.contentItemId === 'string' ? run.contentItemId : '';
  const content = useQuery({ queryKey: ['production-content', contentId], queryFn: () => api<Content>('/api/v1/content/' + contentId), enabled: !!contentId });
  const replicateModelList = replicateModels.data?.models ?? [];
  const openRouterModelList = openRouterModels.data?.models ?? [];
  useEffect(() => {
    const models = textProvider === 'openrouter' ? openRouterModelList : replicateModelList;
    if (!modelSearch.trim() && !textModel && models.length) {
      setTextModel(models[0].id);
    }
  }, [textProvider, textModel, modelSearch, openRouterModelList, replicateModelList]);
  useEffect(() => {
    if (content.data) {
      setRating(Number(content.data.rating ?? 0));
      setFeedback(typeof content.data.rating_feedback === 'string' ? content.data.rating_feedback : '');
    }
  }, [content.data?.id, content.data?.rating, content.data?.rating_feedback]);

  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['runs'] }),
      client.invalidateQueries({ queryKey: ['run-detail', selectedId] }),
      client.invalidateQueries({ queryKey: ['production-content', contentId] }),
    ]);
  };
  const ficbookSearch = useMutation({
    mutationFn: () => api<FicbookSearchResponse>('/api/v1/production/sources/ficbook/search', {
      method: 'POST',
      body: JSON.stringify({
        query: ficbookQuery,
        limit: 10,
        excludeTags: ficbookExcludeTags,
        includeTags: ficbookIncludeTags,
        sizeCategories: ficbookSizeCategories,
      }),
    }),
    onSuccess: (result) => {
      setSelectedFicbookId(result.items[0]?.id ?? '');
    },
  });
  const selectedFicbook = ficbookSearch.data?.items.find((item) => item.id === selectedFicbookId) ?? null;
  const ficbookRandom = useMutation({
    mutationFn: () => api<FicbookRandomResponse>('/api/v1/production/sources/ficbook/random', {
      method: 'POST',
      body: JSON.stringify({
        excludeTags: ficbookExcludeTags,
        includeTags: ficbookIncludeTags,
        sizeCategories: ficbookSizeCategories,
      }),
    }),
    onSuccess: (result) => {
      setRandomFicbook(result.item);
      setSelectedFicbookId(result.item.id);
      messageApi.success(`Случайный фанфик выбран за ${result.stats.attempts} попыток`);
    },
  });
  const selectedFicbookWork = selectedFicbook ??
    (randomFicbook?.id === selectedFicbookId ? randomFicbook : null);
  const generationBrief = sourceMode === 'ficbook' ? sourceBrief : brief;

  const create = useMutation({
    mutationFn: () => api<Data>('/api/v1/production/runs', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'crm-' + crypto.randomUUID() },
      body: JSON.stringify({
        brief: generationBrief,
        textProvider,
        textModel,
        ...(sourceMode === 'ficbook' && selectedFicbookId
          ? { storySource: { type: 'ficbook', workId: selectedFicbookId } }
          : {}),
      }),
    }),
    onSuccess: async (result) => {
      const row = object(result.run);
      if (typeof row.id === 'string') setSelectedId(row.id);
      await refresh();
      messageApi.success('Запуск добавлен в очередь');
    },
  });
  const changeSettings = useMutation({
    mutationFn: (enabledStages: Record<StageId, boolean>) => api<Settings>('/api/v1/production/pipeline-settings', { method: 'PATCH', body: JSON.stringify({ enabledStages }) }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ['pipeline-settings'] }); messageApi.success('Настройки сохранены'); },
  });
  const command = useMutation({
    mutationFn: (name: string) => api<Data>('/api/v1/production/runs/' + selectedId + '/' + name, { method: 'POST' }),
    onSuccess: async (_result, name) => {
      await refresh();
      messageApi.success(({ pause: 'Пауза запрошена', resume: 'Выполнение продолжено', approve: 'Генерация изображений подтверждена', retry: 'Повторный запуск добавлен в очередь', cancel: 'Запуск отменён' } as Record<string, string>)[name] ?? 'Готово');
    },
  });
  const saveRating = useMutation({
    mutationFn: () => api<Data>('/api/v1/content/' + contentId + '/rating', { method: 'POST', body: JSON.stringify({ rating, feedback }) }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ['production-content', contentId] }); messageApi.success('Оценка сохранена'); },
  });
  const distribute = useMutation({
    mutationFn: () => api<Data>('/api/v1/publications/content/' + contentId + '/distribute', { method: 'POST' }),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ['distributions'] }); messageApi.success('Публикация создана и поставлена в очередь'); },
  });

  const enabled = settings.data?.enabledStages ?? { idea_generation: true, story_development: true, editorial_review: true, image_generation: true };
  const rows = runs.data ?? [];
  const storyDraft = object(run?.storyDraft);
  const idea = object(run?.idea);
  const review = object(run?.editorialReview);
  const scores = object(review.scores);
  const stages = array(detail.data?.stages);
  const prompts = array(run?.imagePrompts);
  const storySource = object(run?.storySource);
  const assets = array(content.data?.slides);
  const awaiting = run?.status === 'awaiting_approval';
  const paused = run?.status === 'paused';
  const ready = run?.status === 'ready' && !!contentId;
  const canCancel = ['queued', 'paused', 'awaiting_approval'].includes(String(run?.status));
  const hasContentStory = !!run?.story;
  const stageNames = definitions.map((stage) => stage.id);
  const currentIndex = stageNames.indexOf(String(run?.currentStage ?? '') as StageId);
  const stageName = String(run?.currentStage ?? '');
  const step = currentIndex >= 0 ? currentIndex : stageName.startsWith('editorial_review') || stageName === 'image_prompt_engineering' || awaiting ? 2 : stageName.startsWith('image_generation') || stageName === 'visual_qa' || ready ? 3 : 0;
  const scoreLabels: Record<string, string> = { hook: 'Hook', storyDevelopment: 'Развитие', plotTurn: 'Поворот', logic: 'Логика', transitions: 'Переходы', characterConsistency: 'Персонажи', ending: 'Финал', visualClarity: 'Визуальная ясность' };
  const replicateOptions = replicateModelList.map((model) => ({
    value: 'replicate|' + model.id,
    label: model.name,
  }));
  if (textProvider === 'replicate' && textModel && !replicateModelList.some((model) => model.id === textModel)) {
    replicateOptions.unshift({ value: 'replicate|' + textModel, label: textModel });
  }
  const openRouterOptions = openRouterModelList.map((model) => ({
    value: 'openrouter|' + model.id,
    label: model.name,
  }));
  if (textProvider === 'openrouter' && textModel && !openRouterModelList.some((model) => model.id === textModel)) {
    openRouterOptions.unshift({ value: 'openrouter|' + textModel, label: textModel });
  }
  const modelOptions = [
    {
      label: debouncedModelSearch.length >= 2 ? 'Replicate · поиск по каталогу' : 'Replicate · введи название для поиска',
      options: replicateOptions,
    },
    {
      label: 'OpenRouter · бесплатные',
      options: openRouterOptions,
    },
  ];

  const updateStage = (stage: StageId, checked: boolean) => changeSettings.mutate({ ...enabled, [stage]: checked });
  const columns = [
    { title: 'Run', dataIndex: 'id', key: 'id', width: 100, render: (id: string) => <Typography.Text code>{id.slice(0, 8)}</Typography.Text> },
    { title: 'Brief', dataIndex: 'brief', key: 'brief', ellipsis: true },
    { title: 'Этап', dataIndex: 'currentStage', key: 'stage', width: 160, render: (value: string) => value?.replaceAll('_', ' ') || 'queued' },
    { title: 'Статус', dataIndex: 'status', key: 'status', width: 130, render: (value: string) => <Tag color={color(value)}>{value?.replaceAll('_', ' ')}</Tag> },
    { title: 'Создан', dataIndex: 'createdAt', key: 'created', width: 160, render: date },
    { title: '', key: 'open', width: 76, render: (_: unknown, row: Run) => <Button size="small" onClick={() => setSelectedId(row.id)}>Открыть</Button> },
  ];

  return <>
    {contextHolder}
    <Space direction="vertical" size={16} style={{ display: 'flex' }}>
      <div>
        <Typography.Title level={2} style={{ margin: 0 }}>Производство комиксов</Typography.Title>
        <Typography.Text type="secondary">Живой контроль ИИ-этапов, ручное подтверждение генерации и оценка готовой карусели.</Typography.Text>
      </div>
      <Row gutter={[16, 16]}>
        <Col xs={24} xl={10}>
          <Card title="Автоматическое расписание" size="small">
            <Descriptions column={1} size="small">
              <Descriptions.Item label="Планировщик"><Badge status={Boolean(schedule.data?.enabled) && !Boolean(schedule.data?.paused) ? 'success' : 'default'} text={Boolean(schedule.data?.enabled) && !Boolean(schedule.data?.paused) ? 'Активен' : 'Остановлен'}/></Descriptions.Item>
              <Descriptions.Item label="Локальное время">{text(schedule.data?.localTime)} · {text(schedule.data?.timezone)}</Descriptions.Item>
              <Descriptions.Item label="Следующий слот">{text(schedule.data?.nextSlotLocalTime, 'Не запланирован')}</Descriptions.Item>
              <Descriptions.Item label="Лимит сегодня">{String(schedule.data?.used ?? 0)} / {String(schedule.data?.dailyQuota ?? 0)}</Descriptions.Item>
            </Descriptions>
          </Card>
        </Col>
        <Col xs={24} xl={14}>
          <Card title="Новый запуск" size="small">
            <Space style={{ marginBottom: 12 }} wrap>
              <Typography.Text strong>Источник сюжета</Typography.Text>
              <Radio.Group
                value={sourceMode}
                optionType="button"
                buttonStyle="solid"
                onChange={(event) => {
                  setSourceMode(event.target.value as StorySourceMode);
                  setSelectedFicbookId('');
                }}
                options={[
                  { label: 'Своя тема', value: 'manual' },
                  { label: 'Взять из Ficbook', value: 'ficbook' },
                ]}
              />
            </Space>
            {sourceMode === 'ficbook' && <>
              <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
                Поиск просматривает следующие страницы, пока не найдёт до 10 подходящих работ. Любой исключённый тег отбрасывает работу целиком.
              </Typography.Paragraph>
              <Input
                value={ficbookQuery}
                onChange={(event) => setFicbookQuery(event.target.value)}
                placeholder="Поисковый запрос на Ficbook"
                maxLength={200}
                onPressEnter={() => {
                  setRandomFicbook(null);
                  ficbookRandom.reset();
                  ficbookSearch.mutate();
                }}
              />
              <Row gutter={[8, 8]} style={{ marginTop: 8 }}>
                <Col xs={24} md={12}>
                  <Typography.Text type="secondary">Исключить метки</Typography.Text>
                  <Select
                    mode="tags"
                    style={{ width: '100%' }}
                    value={ficbookExcludeTags}
                    onChange={setFicbookExcludeTags}
                    tokenSeparators={[',']}
                    placeholder="Например: инцест, насилие"
                  />
                </Col>
                <Col xs={24} md={12}>
                  <Typography.Text type="secondary">Обязательные метки</Typography.Text>
                  <Select
                    mode="tags"
                    style={{ width: '100%' }}
                    value={ficbookIncludeTags}
                    onChange={setFicbookIncludeTags}
                    tokenSeparators={[',']}
                    placeholder="Все указанные метки должны быть у работы"
                  />
                </Col>
                <Col xs={24}>
                  <Typography.Text type="secondary">Размер фанфика</Typography.Text>
                  <Select
                    mode="multiple"
                    style={{ width: '100%' }}
                    value={ficbookSizeCategories}
                    onChange={setFicbookSizeCategories}
                    placeholder="Все размерности"
                    options={['Драббл', 'Мини', 'Миди', 'Макси'].map((value) => ({ value, label: value }))}
                  />
                </Col>
                <Col xs={24}>
                  <Space wrap>
                    <Button
                      type="default"
                      onClick={() => {
                        setSelectedFicbookId('');
                        setRandomFicbook(null);
                        ficbookRandom.reset();
                        ficbookSearch.mutate();
                      }}
                      loading={ficbookSearch.isPending}
                      disabled={ficbookQuery.trim().length < 2 || ficbookRandom.isPending}
                    >
                      Найти фанфики
                    </Button>
                    <Button
                      type="primary"
                      onClick={() => {
                        setSelectedFicbookId('');
                        setRandomFicbook(null);
                        ficbookSearch.reset();
                        ficbookRandom.mutate();
                      }}
                      loading={ficbookRandom.isPending}
                      disabled={ficbookSearch.isPending}
                    >
                      Случайный фанфик
                    </Button>
                  </Space>
                </Col>
              </Row>
              {ficbookSearch.isError && <Alert type="error" showIcon message="Не удалось выполнить поиск Ficbook" description={String(ficbookSearch.error)} style={{ marginTop: 10 }}/>}
              {ficbookRandom.isError && <Alert type="error" showIcon message="Не удалось получить случайный фанфик" description={String(ficbookRandom.error)} style={{ marginTop: 10 }}/>}
              {ficbookRandom.data && <Alert
                type="info"
                showIcon
                style={{ marginTop: 10 }}
                message={`Случайный фанфик выбран за ${ficbookRandom.data.stats.attempts} попыток`}
                description={`Пропущено по исключённым меткам: ${ficbookRandom.data.stats.skippedByExcludedTags}; по другим фильтрам: ${ficbookRandom.data.stats.skippedByOtherFilters}.`}
              />}
              {ficbookSearch.data && <>
                <Alert
                  type={ficbookSearch.data.items.length ? 'info' : 'warning'}
                  showIcon
                  style={{ marginTop: 10 }}
                  message={`Просмотрено страниц: ${ficbookSearch.data.stats.pagesScanned}; карточек: ${ficbookSearch.data.stats.cardsScanned}; пропущено по исключённым тегам: ${ficbookSearch.data.stats.skippedByExcludedTags}; по другим фильтрам: ${ficbookSearch.data.stats.skippedByOtherFilters}.`}
                  description={ficbookSearch.data.stats.hasMore ? 'Лимит страниц достигнут до получения нужного количества результатов. Уточни запрос или фильтры.' : undefined}
                />
                {ficbookSearch.data.items.length > 0 && <Select
                  style={{ width: '100%', marginTop: 10 }}
                  value={selectedFicbookId || undefined}
                  placeholder="Выбери фанфик"
                  optionFilterProp="label"
                  showSearch
                  onChange={setSelectedFicbookId}
                  options={ficbookSearch.data.items.map((item) => ({
                    value: item.id,
                    label: [item.title, item.author, item.sizeCategory].filter(Boolean).join(' · '),
                  }))}
                />}

              </>}
              {selectedFicbookWork && <Card size="small" style={{ marginTop: 10 }} title={selectedFicbookWork.title}>
                <Typography.Text type="secondary">Автор: {selectedFicbookWork.author || 'не указан'} · {selectedFicbookWork.sizeCategory || 'размер не определён'}</Typography.Text>
                <div style={{ marginTop: 8 }}>
                  {(selectedFicbookWork.tags ?? []).map((tag) => <Tag key={tag}>{tag}</Tag>)}
                </div>
                <Typography.Link href={selectedFicbookWork.url} target="_blank" rel="noreferrer">Открыть на Ficbook</Typography.Link>
              </Card>}
            </>}
            <Typography.Text strong>{sourceMode === 'ficbook' ? 'Инструкции по адаптации' : 'Описание темы'}</Typography.Text>
            <Input.TextArea
              value={generationBrief}
              onChange={(event) => sourceMode === 'ficbook' ? setSourceBrief(event.target.value) : setBrief(event.target.value)}
              autoSize={{ minRows: 2, maxRows: 4 }}
              style={{ marginTop: 6 }}
            />
            <div className="generation-create-controls">
              <Typography.Text type="secondary">Генерация изображений начнётся только после твоего подтверждения.</Typography.Text>
              <Typography.Text type="secondary">Поиск моделей обращается напрямую к каталогам Replicate и OpenRouter. Для поиска Replicate введи хотя бы 2 символа.</Typography.Text>
              <div className="generation-create-actions">
                <Select
                  aria-label="Провайдер и модель текста"
                  showSearch
                  optionFilterProp="label"
                  filterOption={false}
                  options={modelOptions}
                  loading={replicateModels.isFetching || openRouterModels.isFetching}
                  value={textModel ? textProvider + '|' + textModel : undefined}
                  placeholder="Провайдер и модель"
                  onSearch={(value) => setModelSearch(value)}
                  onChange={(value: string) => {
                    const separator = value.indexOf('|');
                    const provider = value.slice(0, separator);
                    setTextProvider(provider === 'replicate' ? 'replicate' : 'openrouter');
                    setTextModel(value.slice(separator + 1));
                    setModelSearch('');
                  }}
                />
                <Button
                  type="primary"
                  onClick={() => create.mutate()}
                  disabled={generationBrief.trim().length < 10 || !textModel || (sourceMode === 'ficbook' && !selectedFicbookId)}
                  loading={create.isPending}
                >
                  Создать запуск
                </Button>
              </div>
            </div>
            {(replicateModels.isError || openRouterModels.isError) && <Alert type="warning" showIcon message="Не удалось загрузить список моделей" description={[replicateModels.error, openRouterModels.error].filter(Boolean).map(String).join(' · ')} style={{ marginTop: 10 }}/>}
            {create.error && <Alert type="error" message={String(create.error)} style={{ marginTop: 10 }}/>}
          </Card>
        </Col>
      </Row>

      <Card title="Настройки этапов">
        {definitions.map((stage, index) => {
          const firstOff = definitions.findIndex((entry) => !enabled[entry.id]);
          const downstreamBlocked = firstOff >= 0 && index > firstOff;
          return <div key={stage.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 20, padding: '12px 0', borderBottom: index === definitions.length - 1 ? 0 : '1px solid #292d34' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <Space wrap><Typography.Text strong>{stage.label}</Typography.Text><Tag>{stage.role}</Tag>{downstreamBlocked && <Tag color="warning">Заблокирован предыдущим этапом</Tag>}</Space>
              <Typography.Paragraph type="secondary" style={{ margin: '4px 0 0' }}>{stage.description}</Typography.Paragraph>
            </div>
            <Switch checked={enabled[stage.id]} loading={changeSettings.isPending} onChange={(checked) => updateStage(stage.id, checked)}/>
          </div>;
        })}
        <Alert type="info" showIcon message="Первый выключенный этап останавливает всю цепочку ниже него. Изменение настроек не возобновляет ранее остановленные запуски автоматически."/>
      </Card>

      <Row gutter={[16, 16]} align="top">
        <Col xs={24} xl={9}>
          <Card className="production-queue-card" title="Очередь запусков" styles={{ body: { padding: 0, minWidth: 0 } }}>
            {runs.isLoading ? <div style={{ padding: 24, textAlign: 'center' }}><Spin/></div> : runs.isError ? <Alert type="error" message={String(runs.error)}/> : rows.length ? <Table className="production-queue-table" rowKey="id" size="small" pagination={{ pageSize: 8, position: ['bottomCenter'] }} scroll={{ x: 'max-content' }} dataSource={rows} columns={columns} onRow={(row) => ({ onClick: () => setSelectedId(row.id), style: { cursor: 'pointer' } })}/> : <Empty description="Запусков пока нет"/>}
          </Card>
        </Col>
        <Col xs={24} xl={15}>
          {!selectedId ? <Card><Empty description="Выбери запуск в очереди"/></Card> : detail.isLoading ? <Card><Spin/></Card> : detail.isError ? <Alert type="error" message={String(detail.error)}/> : <>
            <Card title={<Space wrap>Запуск {selectedId.slice(0, 8)} <Tag color={color(String(run?.status))}>{String(run?.status).replaceAll('_', ' ')}</Tag></Space>} extra={<Space wrap>
              {['running', 'queued', 'awaiting_approval'].includes(String(run?.status)) && <Button onClick={() => command.mutate('pause')}>Пауза</Button>}
              {paused && <Button type="primary" onClick={() => command.mutate('resume')}>Продолжить</Button>}
              {awaiting && <Button type="primary" disabled={!enabled.image_generation || !hasContentStory} onClick={() => command.mutate('approve')}>Подтвердить генерацию</Button>}
              {['failed', 'qa_failed'].includes(String(run?.status)) && <Button onClick={() => command.mutate('retry')}>Повторить</Button>}
              {canCancel && <Popconfirm title="Отменить запуск?" onConfirm={() => command.mutate('cancel')}><Button danger>Отменить</Button></Popconfirm>}
            </Space>}>
              <Typography.Paragraph type="secondary">Создан: {date(run?.createdAt)} · Начат: {date(run?.startedAt)}</Typography.Paragraph>
              {storySource.type === 'ficbook' && <Typography.Paragraph type="secondary">
                Источник сюжета: Ficbook · {text(storySource.title, String(storySource.workId ?? ''))}
              </Typography.Paragraph>}
              {typeof run?.pauseReason === 'string' && <Alert type="warning" message="Запуск приостановлен" description={run.pauseReason} style={{ marginBottom: 12 }}/>}
              {typeof run?.error === 'string' && <Alert type="error" message={run.error} style={{ marginBottom: 12 }}/>}
              {awaiting && <Alert type="success" message="Сценарий ждёт твоего подтверждения" description="Проверь идею, сюжет и промпты. Kling ещё не запускался." style={{ marginBottom: 12 }}/>}
              <Steps current={Math.min(step, 3)} size="small" responsive items={definitions.map((stage, index) => ({ title: stage.label, status: (run?.status === 'ready' ? 'finish' : index < step ? 'finish' : index === step && run?.status === 'running' ? 'process' : 'wait') as 'finish' | 'process' | 'wait' }))}/>
              {command.error && <Alert type="error" message={String(command.error)} style={{ marginTop: 12 }}/>}
            </Card>

            {run?.idea && <Card title="Этап 1 · Идея" style={{ marginTop: 14 }}>
              <Typography.Title level={4}>{text(idea.topic)}</Typography.Title>
              <Descriptions column={1} size="small">
                <Descriptions.Item label="Аудитория">{text(idea.audience)}</Descriptions.Item>
                <Descriptions.Item label="Эмоция">{text(idea.emotionalTone)}</Descriptions.Item>
                <Descriptions.Item label="Hook">{text(idea.hook)}</Descriptions.Item>
                <Descriptions.Item label="Конфликт">{text(idea.conflict)}</Descriptions.Item>
                <Descriptions.Item label="Главная мысль">{text(idea.coreMessage)}</Descriptions.Item>
                <Descriptions.Item label="Потенциал">{text(idea.sharePotential)}</Descriptions.Item>
              </Descriptions>
            </Card>}

            {run?.storyDraft && <Card title="Этап 2 · Полный сценарий" style={{ marginTop: 14 }}>
              <Typography.Title level={4}>{text(storyDraft.title)}</Typography.Title>
              <Typography.Paragraph>{text(storyDraft.premise)}</Typography.Paragraph>
              <Typography.Text type="secondary">Слайдов: {array(storyDraft.slides).length} · Панелей: {array(storyDraft.slides).length * 2}</Typography.Text>
              <Divider/>
              <JsonView value={storyDraft}/>
            </Card>}

            {run?.editorialReview && <Card title="Этап 3 · Редакционная оценка" style={{ marginTop: 14 }}>
              <Row gutter={[8, 8]}>
                {Object.entries(scores).map(([key, value]) => <Col xs={12} sm={8} md={6} key={key}><div style={{ border: '1px solid #292d34', borderRadius: 6, padding: 10 }}><Typography.Text type="secondary">{scoreLabels[key] ?? key}</Typography.Text><Typography.Title level={3} style={{ margin: '4px 0 0' }}>{String(value)}<Typography.Text type="secondary">/10</Typography.Text></Typography.Title></div></Col>)}
              </Row>
              {array(review.editorialNotes).length > 0 && <ul>{array(review.editorialNotes).map((note, index) => <li key={index}>{String(note)}</li>)}</ul>}
              {array(run.diagnostics).length > 0 && <Alert type="warning" message="Замечания редактора" description={<ul style={{ margin: 0, paddingLeft: 18 }}>{array(run.diagnostics).map((item, index) => <li key={index}>{text(object(item).message)}</li>)}</ul>}/>}
            </Card>}

            {prompts.length > 0 && <Card title="Готовые промпты для Kling" extra={<Tag color="success">{prompts.length} слайда</Tag>} style={{ marginTop: 14 }}>
              {prompts.map((prompt, index) => <Card key={String(prompt.order ?? index)} size="small" title={'Слайд ' + String(prompt.order ?? index + 1)} style={{ marginBottom: 10 }}><Typography.Paragraph copyable={{ text: text(prompt.prompt, '') }} style={{ whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto' }}>{text(prompt.prompt)}</Typography.Paragraph></Card>)}
            </Card>}

            {stages.length > 0 && <Card title="История выполнения" style={{ marginTop: 14 }}>
              <Timeline items={stages.map((stage) => ({ color: stage.status === 'completed' ? 'green' : stage.status === 'failed' ? 'red' : 'blue', children: <div><Space wrap><Typography.Text strong>{text(stage.stage)}</Typography.Text><Tag color={color(String(stage.status))}>{text(stage.status)}</Tag><Typography.Text type="secondary">Попытка {String(stage.attempt ?? 1)} · {text(stage.provider, 'internal')}</Typography.Text></Space><Typography.Paragraph type="secondary" style={{ margin: '4px 0' }}>{date(stage.started_at)} {stage.finished_at ? '— ' + date(stage.finished_at) : '— выполняется'}</Typography.Paragraph>
                  {typeof stage.model === 'string' && <Typography.Text type="secondary">Модель: {stage.model}</Typography.Text>}
                  {typeof stage.error_message === 'string' && <Typography.Text type="danger">{stage.error_message}</Typography.Text>}
                  {(typeof stage.input_metadata === 'object' || typeof stage.output_metadata === 'object') && <details open style={{ marginTop: 6 }}>
                    <summary style={{ cursor: 'pointer', color: '#b8bec8' }}>Входные данные и результат этапа</summary>
                    <StageOutputView input={stage.input_metadata ?? {}} value={stage.output_metadata ?? {}} status={String(stage.status ?? '')}/>
                  </details>}</div> }))}/>
            </Card>}

            {ready && <Card title="Готовая карусель" extra={<Tag color="success">Готова к проверке</Tag>} style={{ marginTop: 14 }}>
              <Typography.Title level={4}>{text(content.data?.title)}</Typography.Title>
              {content.isLoading ? <Spin/> : content.isError ? <Alert type="error" message={String(content.error)}/> : <Image.PreviewGroup><Row gutter={[10, 10]}>{assets.map((asset, index) => <Col xs={12} sm={8} md={6} key={String(asset.id ?? index)}><Image src={'/api/v1/media/assets/' + String(asset.id)} alt={'Слайд ' + (index + 1)} width="100%" style={{ aspectRatio: '9 / 16', objectFit: 'cover', borderRadius: 5 }}/><Typography.Text type="secondary">Слайд {index + 1}</Typography.Text></Col>)}</Row></Image.PreviewGroup>}
              <Divider/>
              <Typography.Title level={5}>Твоя оценка</Typography.Title>
              <Typography.Paragraph type="secondary">Оценка сохраняется в истории и поможет понять, какие истории тебе нравятся. Любую оценку можно отправить в публикацию.</Typography.Paragraph>
              <Space direction="vertical">
                <Rate value={rating} onChange={setRating} tooltips={['Слабо', 'Ниже ожиданий', 'Нормально', 'Хорошо', 'Отлично']}/>
                <Input.TextArea value={feedback} onChange={(event) => setFeedback(event.target.value)} rows={2} maxLength={1000} placeholder="Комментарий к оценке (необязательно)"/>
                <Button type="primary" disabled={rating < 1} loading={saveRating.isPending} onClick={() => saveRating.mutate()}>Сохранить оценку</Button>
              </Space>
              {saveRating.error && <Alert type="error" message={String(saveRating.error)} style={{ marginTop: 10 }}/>}
              <Divider/>
              <Button type="primary" loading={distribute.isPending} onClick={() => distribute.mutate()}>Создать публикацию и поставить в очередь</Button>
              <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>Автоматической публикации после генерации нет — только после этого действия.</Typography.Paragraph>
              {distribute.error && <Alert type="error" message={String(distribute.error)}/>}
            </Card>}
          </>}
        </Col>
      </Row>
    </Space>
  </>;
}
