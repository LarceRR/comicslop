import { BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { ProductionService } from './production.service';

export interface GenerationScheduleSettings {
  timezone: string;
  activeDays: number[];
  windowStart: string;
  windowEnd: string;
  dailyQuota: number;
  paused: boolean;
}

interface ScheduleSettingsRow {
  timezone: string;
  active_days: number[];
  window_start: string;
  window_end: string;
  daily_quota: number;
  paused: boolean;
}

export interface ZonedClock {
  date: string;
  weekday: number;
  minuteOfDay: number;
  hour: number;
  minute: number;
}

const WEEKDAY_NUMBERS: Record<string, number> = {
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
  Sun: 7,
};

export function getZonedClock(date: Date, timezone: string): ZonedClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const values = new Map(parts.map((part) => [part.type, part.value]));
  const year = values.get('year') ?? '';
  const month = values.get('month') ?? '';
  const day = values.get('day') ?? '';
  const hour = Number(values.get('hour'));
  const minute = Number(values.get('minute'));
  const weekdayValue = WEEKDAY_NUMBERS[values.get('weekday') ?? ''];
  if (
    !year ||
    !month ||
    !day ||
    weekdayValue === undefined ||
    !Number.isInteger(weekdayValue) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute)
  ) {
    throw new BadRequestException('Unable to resolve the requested IANA timezone');
  }
  const weekday = weekdayValue;
  return {
    date: year + '-' + month + '-' + day,
    weekday,
    minuteOfDay: hour * 60 + minute,
    hour,
    minute,
  };
}

export function timeToMinutes(value: string): number {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new BadRequestException('Schedule times must use HH:mm');
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (
    !Number.isInteger(hour) ||
    hour < 0 ||
    hour > 23 ||
    !Number.isInteger(minute) ||
    minute < 0 ||
    minute > 59
  ) {
    throw new BadRequestException('Schedule times must use HH:mm');
  }
  return hour * 60 + minute;
}

export function computeScheduledSlots(start: string, end: string, quota: number): number[] {
  const startMinute = timeToMinutes(start);
  const endMinute = timeToMinutes(end);
  if (endMinute <= startMinute)
    throw new BadRequestException('Schedule window end must be later than its start');
  if (!Number.isInteger(quota) || quota < 1 || quota > 24) {
    throw new BadRequestException('Daily generation quota must be between 1 and 24');
  }
  const interval = (endMinute - startMinute) / quota;
  return Array.from({ length: quota }, (_, index) =>
    Math.floor(startMinute + interval * (index + 0.5)),
  );
}

function formatTime(minutes: number): string {
  return (
    String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
  );
}

@Injectable()
export class GenerationSchedulerService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    @Inject(DATABASE_POOL) private readonly database: Pool,
    @Inject(ProductionService) private readonly production: ProductionService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!this.config.get<boolean>('GENERATION_SCHEDULER_ENABLED', true)) return;
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, 15_000);
    this.timer.unref();
    await this.tick();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async getSettings(): Promise<GenerationScheduleSettings> {
    const result = await this.database.query<ScheduleSettingsRow>(
      'SELECT timezone, active_days, window_start::text, window_end::text, daily_quota, paused FROM generation_schedule_settings WHERE singleton = true',
    );
    const row = result.rows[0];
    if (!row) {
      return {
        timezone: this.config.get<string>('OWNER_TIMEZONE', 'Europe/Amsterdam'),
        activeDays: [1, 2, 3, 4, 5, 6, 7],
        windowStart: '09:00',
        windowEnd: '21:00',
        dailyQuota: this.config.get<number>('DAILY_GENERATION_QUOTA', 4),
        paused: false,
      };
    }
    return {
      timezone: row.timezone,
      activeDays: row.active_days,
      windowStart: row.window_start.slice(0, 5),
      windowEnd: row.window_end.slice(0, 5),
      dailyQuota: row.daily_quota,
      paused: row.paused,
    };
  }

  async updateSettings(
    input: Partial<GenerationScheduleSettings>,
  ): Promise<GenerationScheduleSettings> {
    const current = await this.getSettings();
    const next: GenerationScheduleSettings = {
      timezone: input.timezone ?? current.timezone,
      activeDays: input.activeDays ?? current.activeDays,
      windowStart: input.windowStart ?? current.windowStart,
      windowEnd: input.windowEnd ?? current.windowEnd,
      dailyQuota: input.dailyQuota ?? current.dailyQuota,
      paused: input.paused ?? current.paused,
    };

    if (typeof next.timezone !== 'string' || next.timezone.length > 64) {
      throw new BadRequestException('Timezone must be a valid IANA identifier');
    }
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: next.timezone }).format(new Date());
    } catch {
      throw new BadRequestException('Timezone must be a valid IANA identifier');
    }
    if (
      !Array.isArray(next.activeDays) ||
      next.activeDays.length < 1 ||
      next.activeDays.some((day) => !Number.isInteger(day) || day < 1 || day > 7) ||
      new Set(next.activeDays).size !== next.activeDays.length
    ) {
      throw new BadRequestException(
        'activeDays must contain unique ISO weekday numbers from 1 to 7',
      );
    }
    if (timeToMinutes(next.windowEnd) <= timeToMinutes(next.windowStart)) {
      throw new BadRequestException('Schedule window end must be later than its start');
    }
    if (!Number.isInteger(next.dailyQuota) || next.dailyQuota < 1 || next.dailyQuota > 24) {
      throw new BadRequestException('dailyQuota must be an integer between 1 and 24');
    }
    if (typeof next.paused !== 'boolean') {
      throw new BadRequestException('paused must be a boolean');
    }

    await this.database.query(
      'UPDATE generation_schedule_settings SET timezone = $1, active_days = $2, window_start = $3::time, window_end = $4::time, daily_quota = $5, paused = $6, updated_at = now() WHERE singleton = true',
      [
        next.timezone,
        next.activeDays,
        next.windowStart,
        next.windowEnd,
        next.dailyQuota,
        next.paused,
      ],
    );
    return next;
  }

  async getStatus() {
    const settings = await this.getSettings();
    const clock = getZonedClock(new Date(), settings.timezone);
    const usedResult = await this.database.query<{ used: string }>(
      'SELECT count(*)::text AS used FROM generation_runs WHERE quota_date = $1 AND quota_consumed = true',
      [clock.date],
    );
    const used = Number(usedResult.rows[0]?.used ?? 0);
    const activeToday = settings.activeDays.includes(clock.weekday);
    const slots = computeScheduledSlots(
      settings.windowStart,
      settings.windowEnd,
      settings.dailyQuota,
    );
    const enabled = this.config.get<boolean>('GENERATION_SCHEDULER_ENABLED', true);
    const nextSlot =
      enabled && activeToday && !settings.paused
        ? slots.find((slot) => slot > clock.minuteOfDay)
        : undefined;
    return {
      ...settings,
      enabled,
      localDate: clock.date,
      localTime: formatTime(clock.minuteOfDay),
      used,
      remaining: Math.max(0, settings.dailyQuota - used),
      activeToday,
      nextSlotLocalTime: nextSlot === undefined ? null : formatTime(nextSlot),
    };
  }

  async resetDailyCounter(): Promise<{ date: string; reset: number }> {
    const settings = await this.getSettings();
    const clock = getZonedClock(new Date(), settings.timezone);
    const lockKey = 'comicslop-quota:' + settings.timezone + ':' + clock.date;
    const client = await this.database.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [lockKey]);
      const result = await client.query<{ id: string }>(
        'UPDATE generation_runs SET quota_consumed = false WHERE quota_date = $1 AND quota_consumed = true RETURNING id',
        [clock.date],
      );
      await client.query('COMMIT');
      return { date: clock.date, reset: result.rowCount ?? result.rows.length };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async tick(): Promise<void> {
    if (this.running || !this.config.get<boolean>('GENERATION_SCHEDULER_ENABLED', true)) return;
    this.running = true;
    try {
      const settings = await this.getSettings();
      if (settings.paused) return;
      const clock = getZonedClock(new Date(), settings.timezone);
      if (!settings.activeDays.includes(clock.weekday)) return;
      const slots = computeScheduledSlots(
        settings.windowStart,
        settings.windowEnd,
        settings.dailyQuota,
      );
      const brief = this.config.get<string>(
        'COMIC_DEFAULT_BRIEF',
        'Create an original social-comic idea from a random human theme. Choose freely among everyday life, nostalgia, sadness, injustice, social conflict, kindness and hope. Build a coherent emotional story.',
      );
      for (let index = 0; index < slots.length; index += 1) {
        const slot = slots[index];
        if (slot === undefined || slot > clock.minuteOfDay) break;
        const idempotencyKey = 'schedule:' + clock.date + ':' + String(index + 1);
        try {
          await this.production.createRun(brief, idempotencyKey, true);
        } catch (error) {
          if (error instanceof HttpException && error.getStatus() === HttpStatus.TOO_MANY_REQUESTS)
            break;
          throw error;
        }
      }
    } finally {
      this.running = false;
    }
  }
}
