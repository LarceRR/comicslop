import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { Pool } from 'pg';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { HealthService } from '../health/health.service';
import { MediaService } from '../media/media.service';

interface CountRow {
  count: string;
}

@Injectable()
export class CrmService {
  constructor(
    @Inject(DATABASE_POOL) private readonly database: Pool,
    @Inject(HealthService) private readonly health: HealthService,
    @Inject(MediaService) private readonly media: MediaService,
  ) {}

  async publicationPreferences() {
    const result = await this.database.query<{
      default_providers: string[];
      updated_at: Date | string;
    }>('SELECT default_providers, updated_at FROM owner_preferences WHERE singleton_id = 1');
    const row = result.rows[0];
    return {
      defaultProviders: row?.default_providers ?? ['instagram', 'vk'],
      updatedAt:
        row?.updated_at instanceof Date ? row.updated_at.toISOString() : (row?.updated_at ?? null),
    };
  }

  async updatePublicationPreferences(body: Record<string, unknown>) {
    const allowed = ['instagram', 'vk'];
    const values = body.defaultProviders;
    if (
      !Array.isArray(values) ||
      values.length === 0 ||
      values.some((value) => typeof value !== 'string' || !allowed.includes(value))
    ) {
      throw new BadRequestException(
        'defaultProviders must contain at least one supported provider: instagram, vk',
      );
    }
    const providers = values as string[];
    if (new Set(providers).size !== providers.length) {
      throw new BadRequestException('defaultProviders must not contain duplicates');
    }
    const result = await this.database.query<{
      default_providers: string[];
      updated_at: Date | string;
    }>(
      'INSERT INTO owner_preferences (singleton_id, default_providers) VALUES (1, $1::text[]) ON CONFLICT (singleton_id) DO UPDATE SET default_providers = EXCLUDED.default_providers, updated_at = now() RETURNING default_providers, updated_at',
      [providers],
    );
    const row = result.rows[0];
    if (!row)
      throw new InternalServerErrorException('Publication preferences could not be updated');
    await this.audit('settings.publication_updated', 'owner_preferences', '1', {
      defaultProviders: row.default_providers,
    });
    return {
      defaultProviders: row.default_providers,
      updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
    };
  }

  async dashboardSummary() {
    const [content, generatedToday, active, ready, scheduled, published, failed, upcoming] =
      await Promise.all([
        this.database.query<CountRow>('SELECT count(*)::text count FROM content_items'),
        this.database.query<CountRow>(
          "SELECT count(*)::text count FROM generation_runs WHERE status = 'ready' AND created_at >= date_trunc('day', now())",
        ),
        this.database.query<CountRow>(
          "SELECT count(*)::text count FROM generation_runs WHERE status IN ('queued','running')",
        ),
        this.database.query<CountRow>(
          "SELECT count(*)::text count FROM content_items WHERE status = 'ready'",
        ),
        this.database.query<CountRow>(
          "SELECT count(*)::text count FROM publication_deliveries WHERE status = 'scheduled'",
        ),
        this.database.query<CountRow>(
          "SELECT count(*)::text count FROM publication_deliveries WHERE status = 'published'",
        ),
        this.database.query<CountRow>(
          "SELECT count(*)::text count FROM publication_deliveries WHERE status = 'failed'",
        ),
        this.database.query(
          `SELECT d.id, d.provider, d.status, d.scheduled_at, c.title FROM publication_deliveries d JOIN distributions x ON x.id = d.distribution_id JOIN content_items c ON c.id = x.content_item_id WHERE d.scheduled_at IS NOT NULL AND d.status IN ('scheduled','queued') ORDER BY d.scheduled_at ASC LIMIT 8`,
        ),
      ]);
    return {
      kpis: {
        totalContent: Number(content.rows[0]?.count ?? 0),
        generatedToday: Number(generatedToday.rows[0]?.count ?? 0),
        activeGenerations: Number(active.rows[0]?.count ?? 0),
        readyToPublish: Number(ready.rows[0]?.count ?? 0),
        scheduledPosts: Number(scheduled.rows[0]?.count ?? 0),
        published: Number(published.rows[0]?.count ?? 0),
        failedDeliveries: Number(failed.rows[0]?.count ?? 0),
      },
      upcoming: upcoming.rows,
      checkedAt: new Date().toISOString(),
    };
  }

  async dashboardActivity(limit?: string) {
    const safeLimit = this.limit(limit);
    const result = await this.database.query(
      'SELECT id, event_type, subject_type, subject_id, metadata, created_at FROM audit_events ORDER BY created_at DESC LIMIT $1',
      [safeLimit],
    );
    return result.rows;
  }

  async dashboardHealth() {
    const readiness = await this.health.readiness();
    const queue = await this.database.query<CountRow>(
      'SELECT count(*)::text count FROM job_outbox WHERE dispatched_at IS NULL',
    );
    return {
      ...readiness,
      workers: {
        status: Number(queue.rows[0]?.count ?? 0) > 0 ? 'active' : 'idle',
        pendingOutbox: Number(queue.rows[0]?.count ?? 0),
      },
    };
  }

  async contentList(query: Record<string, string>) {
    const limit = this.limit(query.limit, 50);
    const offset = Math.max(Number(query.offset ?? 0) || 0, 0);
    const status = query.status;
    const search = query.search?.trim();
    const params: unknown[] = [];
    const filters: string[] = [];
    if (status && status !== 'all') {
      params.push(status);
      filters.push(`c.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      filters.push(`(c.title ILIKE $${params.length} OR c.caption ILIKE $${params.length})`);
    }
    params.push(limit, offset);
    const where = filters.length ? 'WHERE ' + filters.join(' AND ') : '';
    const result = await this.database.query(
      `SELECT c.id, c.title, c.caption, c.story, c.status, c.created_at, c.updated_at,
        c.rating, c.rating_feedback,
        (SELECT count(*)::integer FROM media_assets m WHERE m.content_item_id = c.id AND m.status = 'ready') AS slide_count,
        (SELECT m.id FROM media_assets m WHERE m.content_item_id = c.id AND m.status = 'ready' ORDER BY m.position ASC LIMIT 1) AS cover_asset_id
       FROM content_items c ${where} ORDER BY c.updated_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return { items: result.rows, limit, offset };
  }

  async contentGet(id: string) {
    const result = await this.database.query(
      'SELECT c.*, g.brief, g.status AS generation_status, g.current_stage, g.created_at AS generated_at FROM content_items c LEFT JOIN generation_runs g ON g.id = c.generation_run_id WHERE c.id = $1',
      [id],
    );
    const content = result.rows[0];
    if (!content) throw new NotFoundException('Content item was not found');
    const [slides, deliveries, history] = await Promise.all([
      this.database.query(
        "SELECT id, position, mime_type, width, height, byte_size, status, '/api/v1/media/assets/' || id AS preview_path FROM media_assets WHERE content_item_id = $1 AND status = 'ready' ORDER BY position",
        [id],
      ),
      this.database.query(
        'SELECT d.* FROM publication_deliveries d JOIN distributions x ON x.id = d.distribution_id WHERE x.content_item_id = $1',
        [id],
      ),
      this.database.query(
        'SELECT * FROM content_change_history WHERE content_item_id = $1 ORDER BY created_at DESC',
        [id],
      ),
    ]);
    return { ...content, slides: slides.rows, deliveries: deliveries.rows, history: history.rows };
  }

  async rateContent(id: string, body: Record<string, unknown>) {
    const rating = body.rating;
    const feedback = body.feedback;
    if (!Number.isInteger(rating) || Number(rating) < 1 || Number(rating) > 5) {
      throw new BadRequestException('rating must be an integer from 1 to 5');
    }
    if (feedback !== undefined && (typeof feedback !== 'string' || feedback.length > 1000)) {
      throw new BadRequestException('feedback must be a string no longer than 1000 characters');
    }
    const result = await this.database.query(
      'UPDATE content_items SET rating = $2, rating_feedback = $3, updated_at = now() WHERE id = $1 RETURNING id, title, rating, rating_feedback, updated_at',
      [id, rating, typeof feedback === 'string' ? feedback.trim() || null : null],
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException('Content item was not found');
    await this.audit('content.rated', 'content', id, { rating, hasFeedback: Boolean(feedback) });
    return row;
  }

  async contentPatch(id: string, body: Record<string, unknown>) {
    const allowed = ['title', 'caption', 'story'];
    const fields = Object.entries(body).filter(([key]) => allowed.includes(key));
    if (!fields.length)
      throw new BadRequestException(
        'Only title, caption and story can be edited; content status is controlled by production QA',
      );
    for (const [key, value] of fields) {
      if (key === 'title' && (typeof value !== 'string' || !value.trim() || value.length > 300)) {
        throw new BadRequestException('title must contain between 1 and 300 characters');
      }
      if (key === 'caption' && (typeof value !== 'string' || value.length > 5000)) {
        throw new BadRequestException('caption must be a string no longer than 5000 characters');
      }
      if (key === 'story' && (value === null || typeof value !== 'object')) {
        throw new BadRequestException('story must be a JSON object or array');
      }
    }

    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const before = await client.query(
        'SELECT title, caption, story, status FROM content_items WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!before.rows[0]) throw new NotFoundException('Content item was not found');
      const params: unknown[] = [id];
      const assignments = fields.map(([key], index) => {
        params.push(key === 'story' ? JSON.stringify(body[key]) : body[key]);
        return `${key} = $${index + 2}${key === 'story' ? '::jsonb' : ''}`;
      });
      const result = await client.query(
        `UPDATE content_items SET ${assignments.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`,
        params,
      );
      await client.query(
        "INSERT INTO content_change_history (content_item_id, change_type, before_data, after_data) VALUES ($1, 'update', $2::jsonb, $3::jsonb)",
        [id, JSON.stringify(before.rows[0]), JSON.stringify(result.rows[0])],
      );
      await client.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        ['content.updated', 'content', id, JSON.stringify({ fields: fields.map(([key]) => key) })],
      );
      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async contentArchive(id: string) {
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const content = await client.query<{ id: string; status: string }>(
        'SELECT id, status FROM content_items WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!content.rows[0]) throw new NotFoundException('Content item was not found');
      if (content.rows[0].status === 'archived') {
        throw new ConflictException('Content item is already archived');
      }
      const pending = await client.query<{ id: string; status: string }>(
        "SELECT pd.id, pd.status FROM publication_deliveries pd JOIN distributions d ON d.id = pd.distribution_id WHERE d.content_item_id = $1 AND pd.status IN ('ready', 'queued', 'scheduled', 'publishing', 'unknown', 'needs_reauth') LIMIT 1 FOR UPDATE OF pd",
        [id],
      );
      if (pending.rows[0]) {
        throw new ConflictException(
          'Cancel or reconcile outstanding publication delivery ' +
            pending.rows[0].id +
            ' (' +
            pending.rows[0].status +
            ') before archiving this content',
        );
      }
      const result = await client.query(
        "UPDATE content_items SET status = 'archived', updated_at = now() WHERE id = $1 RETURNING *",
        [id],
      );
      await client.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        [
          'content.archived',
          'content',
          id,
          JSON.stringify({ previousStatus: content.rows[0].status }),
        ],
      );
      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async contentDuplicate(id: string) {
    const result = await this.database.query(
      "INSERT INTO content_items (generation_run_id, title, caption, story, quality_report, status) SELECT NULL, title || ' (copy)', caption, story, quality_report, 'draft' FROM content_items WHERE id = $1 RETURNING *",
      [id],
    );
    const copy = result.rows[0];
    if (!copy) throw new NotFoundException('Content item was not found');
    try {
      await this.media.duplicateSlides(id, copy.id as string);
    } catch (error) {
      await this.database.query('DELETE FROM content_items WHERE id = $1', [copy.id]);
      throw error;
    }
    await this.audit('content.duplicated', 'content', copy.id as string, { sourceId: id });
    return copy;
  }

  async promptList(category?: string) {
    const result = category
      ? await this.database.query(
          'SELECT * FROM prompt_templates WHERE category = $1 ORDER BY updated_at DESC',
          [category],
        )
      : await this.database.query('SELECT * FROM prompt_templates ORDER BY updated_at DESC');
    return result.rows;
  }

  async promptCreate(body: Record<string, unknown>) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const category = typeof body.category === 'string' ? body.category.trim() : '';
    const promptText = typeof body.promptText === 'string' ? body.promptText : '';
    if (!name || !category || !promptText)
      throw new BadRequestException('name, category and promptText are required');
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('comicslop:prompt-category:' || $1, 0))",
        [category],
      );
      await client.query(
        "UPDATE prompt_templates SET status = 'draft', updated_at = now() WHERE category = $1 AND status = 'active'",
        [category],
      );
      const template = await client.query(
        'INSERT INTO prompt_templates (name, description, category, model) VALUES ($1,$2,$3,$4) RETURNING *',
        [
          name,
          typeof body.description === 'string' ? body.description : '',
          category,
          typeof body.model === 'string' ? body.model : null,
        ],
      );
      const prompt = template.rows[0];
      const version = await client.query(
        'INSERT INTO prompt_versions (prompt_id, version, name, description, category, prompt_text, model, variables, settings) VALUES ($1,1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb) RETURNING *',
        [
          prompt.id,
          name,
          prompt.description,
          category,
          promptText,
          prompt.model,
          JSON.stringify(body.variables ?? []),
          JSON.stringify(body.settings ?? {}),
        ],
      );
      await client.query(
        "UPDATE prompt_templates SET active_version_id = $1, status = 'active', updated_at = now() WHERE id = $2",
        [version.rows[0].id, prompt.id],
      );
      await client.query('COMMIT');
      return this.promptGet(prompt.id);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async promptGet(id: string) {
    const result = await this.database.query('SELECT * FROM prompt_templates WHERE id = $1', [id]);
    if (!result.rows[0]) throw new NotFoundException('Prompt was not found');
    const [active, executions] = await Promise.all([
      this.database.query('SELECT * FROM prompt_versions WHERE id = $1', [
        result.rows[0].active_version_id,
      ]),
      this.database.query(
        'SELECT * FROM prompt_executions WHERE prompt_id = $1 ORDER BY created_at DESC LIMIT 50',
        [id],
      ),
    ]);
    return {
      ...result.rows[0],
      activeVersion: active.rows[0] ?? null,
      executions: executions.rows,
    };
  }

  async promptPatch(id: string, body: Record<string, unknown>) {
    if (
      'name' in body &&
      (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 120)
    ) {
      throw new BadRequestException('name must contain between 1 and 120 characters');
    }
    if (
      'description' in body &&
      (typeof body.description !== 'string' || body.description.length > 2000)
    ) {
      throw new BadRequestException('description must be a string no longer than 2000 characters');
    }
    if (
      'category' in body &&
      (typeof body.category !== 'string' || !body.category.trim() || body.category.length > 100)
    ) {
      throw new BadRequestException('category must contain between 1 and 100 characters');
    }
    if ('status' in body && !['draft', 'active', 'archived'].includes(String(body.status))) {
      throw new BadRequestException('status must be draft, active or archived');
    }
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query<{ category: string; status: string }>(
        'SELECT category, status FROM prompt_templates WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!current.rows[0]) throw new NotFoundException('Prompt was not found');
      if ('model' in body)
        throw new BadRequestException(
          'Model changes are versioned. Create a new prompt version instead.',
        );
      const fields = ['name', 'description', 'category', 'status'].filter((key) => key in body);
      if (!fields.length) throw new BadRequestException('No editable prompt fields were supplied');
      const nextCategory =
        typeof body.category === 'string' ? body.category : current.rows[0].category;
      const nextStatus = typeof body.status === 'string' ? body.status : current.rows[0].status;
      if (nextStatus === 'active') {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('comicslop:prompt-category:' || $1, 0))",
          [nextCategory],
        );
        await client.query(
          "UPDATE prompt_templates SET status = 'draft', updated_at = now() WHERE category = $1 AND id <> $2 AND status = 'active'",
          [nextCategory, id],
        );
      }
      const params: unknown[] = [id];
      const assignments = fields.map((key, index) => {
        params.push(body[key]);
        return `${key} = $${index + 2}`;
      });
      const result = await client.query(
        `UPDATE prompt_templates SET ${assignments.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`,
        params,
      );
      await client.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        ['prompt.updated', 'prompt', id, JSON.stringify({ fields })],
      );
      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async promptDelete(id: string) {
    const result = await this.database.query(
      "UPDATE prompt_templates SET status = 'archived', updated_at = now() WHERE id = $1 RETURNING id",
      [id],
    );
    if (!result.rows[0]) throw new NotFoundException('Prompt was not found');
    await this.audit('prompt.archived', 'prompt', id, {});
    return { archived: true };
  }

  async promptVersions(id: string) {
    const result = await this.database.query(
      'SELECT * FROM prompt_versions WHERE prompt_id = $1 ORDER BY version DESC',
      [id],
    );
    return result.rows;
  }

  async promptCreateVersion(id: string, body: Record<string, unknown>) {
    const promptText = typeof body.promptText === 'string' ? body.promptText : '';
    if (!promptText.trim()) throw new BadRequestException('promptText is required');
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const prompt = await client.query('SELECT * FROM prompt_templates WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      if (!prompt.rows[0]) throw new NotFoundException('Prompt was not found');
      const max = await client.query<{ version: number }>(
        'SELECT COALESCE(MAX(version), 0) + 1 AS version FROM prompt_versions WHERE prompt_id = $1',
        [id],
      );
      const versionNumber = Number(max.rows[0]?.version ?? 1);
      const result = await client.query(
        'INSERT INTO prompt_versions (prompt_id, version, name, description, category, prompt_text, model, variables, settings) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) RETURNING *',
        [
          id,
          versionNumber,
          typeof body.name === 'string' ? body.name : prompt.rows[0].name,
          typeof body.description === 'string' ? body.description : prompt.rows[0].description,
          typeof body.category === 'string' ? body.category : prompt.rows[0].category,
          promptText,
          typeof body.model === 'string' ? body.model : prompt.rows[0].model,
          JSON.stringify(body.variables ?? []),
          JSON.stringify(body.settings ?? {}),
        ],
      );
      await client.query('UPDATE prompt_templates SET updated_at = now() WHERE id = $1', [id]);
      await client.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        [
          'prompt.version_created',
          'prompt',
          id,
          JSON.stringify({ versionId: result.rows[0].id, version: result.rows[0].version }),
        ],
      );
      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async promptActivate(id: string, versionId?: string) {
    if (!versionId) throw new BadRequestException('versionId is required');
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      const prompt = await client.query<{ category: string }>(
        'SELECT category FROM prompt_templates WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!prompt.rows[0]) throw new NotFoundException('Prompt was not found');
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended('comicslop:prompt-category:' || $1, 0))",
        [prompt.rows[0].category],
      );
      const version = await client.query<{ id: string }>(
        'SELECT id FROM prompt_versions WHERE id = $1 AND prompt_id = $2',
        [versionId, id],
      );
      if (!version.rows[0]) throw new NotFoundException('Prompt version was not found');
      await client.query(
        "UPDATE prompt_templates SET status = 'draft', updated_at = now() WHERE category = $1 AND id <> $2 AND status = 'active'",
        [prompt.rows[0].category, id],
      );
      const result = await client.query(
        "UPDATE prompt_templates SET active_version_id = $2, status = 'active', updated_at = now() WHERE id = $1 RETURNING *",
        [id, versionId],
      );
      await client.query(
        'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
        ['prompt.version_activated', 'prompt', id, JSON.stringify({ versionId })],
      );
      await client.query('COMMIT');
      return result.rows[0];
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async promptExecutions(id: string) {
    const result = await this.database.query(
      'SELECT * FROM prompt_executions WHERE prompt_id = $1 ORDER BY created_at DESC LIMIT 100',
      [id],
    );
    return result.rows;
  }

  async analyticsOverview(from?: string, to?: string) {
    const range = this.range(from, to);
    const [content, generations, publications] = await Promise.all([
      this.database.query<CountRow>(
        'SELECT count(*)::text count FROM content_items WHERE created_at >= $1::timestamptz AND created_at <= $2::timestamptz',
        range,
      ),
      this.database.query<CountRow>(
        'SELECT count(*)::text count FROM generation_runs WHERE created_at >= $1::timestamptz AND created_at <= $2::timestamptz',
        range,
      ),
      this.database.query<CountRow>(
        'SELECT count(*)::text count FROM publication_deliveries WHERE created_at >= $1::timestamptz AND created_at <= $2::timestamptz',
        range,
      ),
    ]);
    return {
      contentCreated: Number(content.rows[0]?.count ?? 0),
      generations: Number(generations.rows[0]?.count ?? 0),
      deliveries: Number(publications.rows[0]?.count ?? 0),
      range: { from: range[0], to: range[1] },
    };
  }

  async analyticsGeneration(from?: string, to?: string) {
    const range = this.range(from, to);
    const [statuses, duration, retries] = await Promise.all([
      this.database.query(
        'SELECT status, count(*)::integer count FROM generation_runs WHERE created_at >= $1::timestamptz AND created_at <= $2::timestamptz GROUP BY status',
        range,
      ),
      this.database.query(
        'SELECT COALESCE(avg(EXTRACT(EPOCH FROM (completed_at - started_at))),0)::double precision AS seconds FROM generation_runs WHERE created_at >= $1::timestamptz AND created_at <= $2::timestamptz',
        range,
      ),
      this.database.query(
        'SELECT COALESCE(sum(retry_count),0)::integer count FROM generation_runs WHERE created_at >= $1::timestamptz AND created_at <= $2::timestamptz',
        range,
      ),
    ]);
    return {
      statuses: statuses.rows,
      averageDurationSeconds: duration.rows[0]?.seconds ?? 0,
      retries: retries.rows[0]?.count ?? 0,
    };
  }

  async analyticsPublications(from?: string, to?: string) {
    const range = this.range(from, to);
    const [providers, statuses] = await Promise.all([
      this.database.query(
        'SELECT provider, count(*)::integer count FROM publication_deliveries WHERE created_at >= $1::timestamptz AND created_at <= $2::timestamptz GROUP BY provider',
        range,
      ),
      this.database.query(
        'SELECT status, count(*)::integer count FROM publication_deliveries WHERE created_at >= $1::timestamptz AND created_at <= $2::timestamptz GROUP BY status',
        range,
      ),
    ]);
    return { providers: providers.rows, statuses: statuses.rows };
  }

  async notifications(limit?: string) {
    const result = await this.database.query(
      'SELECT * FROM notifications ORDER BY created_at DESC LIMIT $1',
      [this.limit(limit)],
    );
    return result.rows;
  }

  async notificationRead(id: string) {
    const result = await this.database.query(
      'UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 RETURNING *',
      [id],
    );
    if (!result.rows[0]) throw new NotFoundException('Notification was not found');
    return result.rows[0];
  }

  async activity(query: Record<string, string>) {
    const limit = this.limit(query.limit);
    const filters: string[] = [];
    const params: unknown[] = [];
    if (query.category) {
      params.push(query.category);
      filters.push(`subject_type = $${params.length}`);
    }
    if (query.search) {
      params.push(`%${query.search}%`);
      filters.push(
        `(event_type ILIKE $${params.length} OR metadata::text ILIKE $${params.length})`,
      );
    }
    params.push(limit);
    const where = filters.length ? 'WHERE ' + filters.join(' AND ') : '';
    const result = await this.database.query(
      `SELECT * FROM audit_events ${where} ORDER BY created_at DESC LIMIT $${params.length}`,
      params,
    );
    return result.rows;
  }

  eventStream(request: Request, response: Response): void {
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    const lastEventHeader = request.header('last-event-id');
    const requestedId = Number(lastEventHeader ?? 0);
    let lastId = Number.isSafeInteger(requestedId) && requestedId > 0 ? requestedId : 0;
    let closed = false;
    let sending = false;
    response.write('retry: 5000\n\n');

    const send = async () => {
      if (closed || sending) return;
      sending = true;
      try {
        const result = await this.database.query(
          'SELECT id, event_type, subject_type, subject_id, metadata, created_at FROM audit_events WHERE id > $1 ORDER BY id ASC LIMIT 100',
          [lastId],
        );
        for (const event of result.rows) {
          if (closed) break;
          lastId = Math.max(lastId, Number(event.id));
          const eventName = String(event.event_type).replace(/[^a-zA-Z0-9._-]/g, '.');
          response.write(
            `id: ${String(event.id)}\nevent: ${eventName}\ndata: ${JSON.stringify(event)}\n\n`,
          );
        }
      } catch {
        if (!closed) response.write(': event poll failed; will retry\n\n');
      } finally {
        sending = false;
      }
    };

    const timer = setInterval(() => {
      if (closed || sending) return;
      response.write(': keep-alive\n\n');
      void send();
    }, 15_000);
    timer.unref();
    request.on('close', () => {
      closed = true;
      clearInterval(timer);
    });
    const start = async () => {
      if (lastEventHeader === undefined) {
        const latest = await this.database.query<{ id: string }>(
          'SELECT COALESCE(MAX(id), 0)::text AS id FROM audit_events',
        );
        lastId = Number(latest.rows[0]?.id ?? 0);
      }
      await send();
    };
    void start().catch(() => {
      if (!closed) response.write(': unable to initialize event stream; will retry\n\n');
    });
  }

  private limit(value?: string, fallback = 50): number {
    const parsed = value ? Number(value) : fallback;
    return Number.isFinite(parsed) ? Math.min(Math.max(Math.trunc(parsed), 1), 100) : fallback;
  }

  private range(from?: string, to?: string): [string, string] {
    const end =
      to && !Number.isNaN(Date.parse(to)) ? new Date(to).toISOString() : new Date().toISOString();
    const start =
      from && !Number.isNaN(Date.parse(from))
        ? new Date(from).toISOString()
        : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    return [start, end];
  }

  private async audit(
    eventType: string,
    subjectType: string,
    subjectId: string,
    metadata: Record<string, unknown>,
  ) {
    await this.database.query(
      'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1,$2,$3,$4::jsonb)',
      [eventType, subjectType, subjectId, JSON.stringify(metadata)],
    );
  }
}
