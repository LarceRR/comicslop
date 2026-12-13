import type { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import {
  computeScheduledSlots,
  GenerationSchedulerService,
  getZonedClock,
  timeToMinutes,
} from './generation-scheduler.service';

describe('generation schedule timezone helpers', () => {
  it('distributes four daily slots inside the configured local window', () => {
    expect(
      computeScheduledSlots('09:00', '21:00', 4).map((value) =>
        timeToMinutes(
          String(Math.floor(value / 60)).padStart(2, '0') +
            ':' +
            String(value % 60).padStart(2, '0'),
        ),
      ),
    ).toEqual([630, 810, 990, 1170]);
  });

  it('uses the owner local clock during the spring DST transition', () => {
    const clock = getZonedClock(new Date('2026-03-29T01:00:00.000Z'), 'Europe/Amsterdam');
    expect(clock.hour).toBe(3);
    expect(clock.minute).toBe(0);
  });

  it('maps weekdays to ISO numbering and keeps repeated local dates stable', () => {
    const firstOccurrence = getZonedClock(new Date('2026-10-25T00:30:00.000Z'), 'Europe/Amsterdam');
    const secondOccurrence = getZonedClock(
      new Date('2026-10-25T01:30:00.000Z'),
      'Europe/Amsterdam',
    );
    expect(firstOccurrence.date).toBe('2026-10-25');
    expect(secondOccurrence.date).toBe(firstOccurrence.date);
    expect(firstOccurrence.weekday).toBe(7);
    expect(secondOccurrence.weekday).toBe(7);
  });
});

describe('GenerationSchedulerService quota counter', () => {
  it('resets the current local day while holding the quota advisory lock', async () => {
    const client = {
      query: jest.fn(async (query: string) => {
        if (query.startsWith('UPDATE generation_runs')) {
          return { rows: [{ id: 'one' }, { id: 'two' }], rowCount: 2 };
        }
        return { rows: [], rowCount: 0 };
      }),
      release: jest.fn(),
    };
    const database = {
      query: jest.fn().mockResolvedValue({
        rows: [{
          timezone: 'UTC',
          active_days: [1, 2, 3, 4, 5, 6, 7],
          window_start: '09:00:00',
          window_end: '21:00:00',
          daily_quota: 4,
          paused: false,
        }],
      }),
      connect: jest.fn().mockResolvedValue(client),
    } as unknown as Pool;
    const config = {
      get: (_key: string, fallback?: unknown) => fallback,
    } as unknown as ConfigService;
    const scheduler = new GenerationSchedulerService(database, {} as never, config);

    const result = await scheduler.resetDailyCounter();

    expect(result.reset).toBe(2);
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE generation_runs'),
      [result.date],
    );
    expect(client.query.mock.calls.map(([query]) => query)).toContain('COMMIT');
    expect(client.release).toHaveBeenCalled();
  });
});
