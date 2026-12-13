import {
  computeScheduledSlots,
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
