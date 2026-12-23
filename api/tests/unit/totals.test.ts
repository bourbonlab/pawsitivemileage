import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Fillup, MaintenanceRecord } from '@pawsitivemileage/contracts';
import { milesIn, monthlySpending, periodOf, periodTotals } from '../../src/lib/totals';
import { FakeDynamo } from '../helpers/fake-dynamo';
import { OWNER, TS, fillup, maintenance, request } from '../helpers/api';

const db = new FakeDynamo();
vi.mock('../../src/lib/dynamo', () => ({ getDocClient: () => db, getTableName: (n: string) => n }));
const { handler: stats } = await import('../../src/handlers/adminStats');

const fills = (...rows: Array<[date: string, odometer: number, over?: object]>) => rows.map(([date, odometer, over], i) => fillup(i, date, odometer, over) as unknown as Fillup);

describe('milesIn', () => {
  const history = fills(['2024-06-01', 1000], ['2024-12-20', 5000], ['2025-01-10', 5600], ['2025-11-01', 9000], ['2027-01-05', 20000]);

  it('puts every mile in exactly one year', () => {
    const years = ['2024', '2025', '2026', '2027'].map((year) => milesIn(history, periodOf(year)));
    expect(years).toEqual([4000, 4000, 0, 11000]); // 600 miles from December to January count in 2025
    expect(years.reduce((a, b) => a + b)).toBe(20000 - 1000);
  });

  it('counts a month with a single fill-up from the one before it', () => {
    expect(milesIn(history, periodOf('2025-01'))).toBe(600);
    expect(milesIn(history, periodOf('2024-06'))).toBe(0); // the first fill-up ever: nothing to count from
  });

  it('is never negative, even when imported readings are out of order', () => {
    expect(milesIn(fills(['2025-01-01', 9000], ['2026-01-01', 100]), periodOf('2026'))).toBe(0);
  });

  it('without a start date, counts from the first fill-up', () => {
    expect(milesIn(history, { endDate: '2025-01-10' })).toBe(4600);
    expect(milesIn(history, {})).toBe(19000);
  });
});

it('periodTotals adds up what falls in the period, both ends included', () => {
  const history = fills(['2025-12-31', 1000], ['2026-01-01', 1300, { mpg: 30, currencySpent: 10.105 }], ['2026-12-31', 1700, { mpg: 40, isPartialFill: true }], ['2027-01-01', 2000]);
  const services = [maintenance(1, '2026-12-31', { cost: 10 }), maintenance(2, '2027-01-01', { cost: 99 })] as unknown as MaintenanceRecord[];
  expect(periodTotals(history, services, periodOf('2026'))).toEqual({
    miles: 700, fuelCost: 50.11, gallons: 20, averageMpg: 35, fillupCount: 2, maintenanceCost: 10, maintenanceCount: 1,
  });
  expect(periodTotals([], [], {})).toEqual({ miles: 0, fuelCost: 0, gallons: 0, averageMpg: null, fillupCount: 0, maintenanceCost: 0, maintenanceCount: 0 });
});

it('monthlySpending is per calendar month', () => {
  expect(monthlySpending(fills(['2026-01-01', 1], ['2026-01-31', 2], ['2026-03-01', 3]))).toEqual([{ month: '2026-01', totalSpent: 80 }, { month: '2026-03', totalSpent: 40 }]);
});

describe('admin statistics', () => {
  beforeEach(() => { db.reset(); vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-31T12:00:00Z') }); });

  it('counts fill-ups on the first and last day of a month once, in that month', async () => {
    db.put('USERS_TABLE', { userId: OWNER, isAdmin: true, GSI1PK: 'USERS', GSI1SK: TS });
    const dates = ['2026-04-01', '2026-04-30', '2026-05-01', '2026-05-31'];
    db.put('FILLUPS_TABLE', ...dates.map((date, i) => ({ ...fillup(i, date, 1000 + i), userId: `user-${i}`, GSI2PK: 'FILLUPS', GSI2SK: date })));
    try {
      const { data } = await request(stats, 'GET', '/v1/admin/stats');
      expect(data.usageTrends).toEqual([
        { month: '2025-12', count: 0 }, { month: '2026-01', count: 0 }, { month: '2026-02', count: 0 },
        { month: '2026-03', count: 0 }, { month: '2026-04', count: 2 }, { month: '2026-05', count: 2 },
      ]);
      expect(data).toMatchObject({ totalUsers: 1, totalFillups: 4, activeUsers: 2 }); // since 1 May, that day included
    } finally {
      vi.useRealTimers();
    }
  });
});
