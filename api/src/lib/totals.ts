/**
 * Totals of a vehicle's records over a period: a year, a month or a report's date range.
 *
 * Miles are counted at the fill-up that ends them, like MPG: a period has the miles from the last
 * fill-up before it to the last one in it. So the miles driven between December's last fill-up
 * and January's first count towards January, and every mile is in exactly one year or month.
 */
import type { Fillup, MaintenanceRecord } from '@pawsitivemileage/contracts';

/** First and last date, both included; leave one out for no limit */
export interface Period {
  startDate?: string | null;
  endDate?: string | null;
}

export interface PeriodTotals {
  miles: number;
  fuelCost: number;
  gallons: number;
  /** Mean MPG of the full fills, or null without any */
  averageMpg: number | null;
  fillupCount: number;
  maintenanceCost: number;
  maintenanceCount: number;
}

export const round2 = (value: number) => Math.round(value * 100) / 100;

export const inPeriod = (date: string, { startDate, endDate }: Period) => (!startDate || date >= startDate) && (!endDate || date <= endDate);

/** A year ('2026') or month ('2026-05') as a period */
export const periodOf = (prefix: string): Period => ({ startDate: prefix, endDate: `${prefix}-99` });

const sum = <T>(items: T[], value: (item: T) => number) => items.reduce((total, item) => total + value(item), 0);

/** Miles driven in the period. `history` is every fill-up of the vehicle, oldest first. */
export function milesIn(history: Fillup[], period: Period): number {
  const readings = history.filter((f) => inPeriod(f.date, period)).map((f) => f.odometerReading);
  if (readings.length === 0) return 0;
  const before = period.startDate ? history.filter((f) => f.date < period.startDate!).at(-1) : undefined;
  // Imported readings can be out of order, so take the extremes, and never less than nothing
  return Math.max(0, Math.max(...readings) - (before?.odometerReading ?? Math.min(...readings)));
}

/** `fillups` and `maintenance` are the vehicle's whole history, oldest first */
export function periodTotals(fillups: Fillup[], maintenance: MaintenanceRecord[], period: Period): PeriodTotals {
  const fills = fillups.filter((f) => inPeriod(f.date, period));
  const services = maintenance.filter((m) => inPeriod(m.datePerformed, period));
  const mpgs = fills.flatMap((f) => f.mpg ?? []);
  return {
    miles: milesIn(fillups, period),
    fuelCost: round2(sum(fills, (f) => f.currencySpent)),
    gallons: round2(sum(fills, (f) => f.gallonsAdded)),
    averageMpg: mpgs.length > 0 ? round2(sum(mpgs, (mpg) => mpg) / mpgs.length) : null,
    fillupCount: fills.length,
    maintenanceCost: round2(sum(services, (m) => m.cost)),
    maintenanceCount: services.length,
  };
}

/** Fuel cost per calendar month, oldest first; months without a fill-up are left out */
export function monthlySpending(fillups: Fillup[]): Array<{ month: string; totalSpent: number }> {
  return monthsOf(fillups).map(([month, fills]) => ({ month, totalSpent: round2(sum(fills, (f) => f.currencySpent)) }));
}

/** Fill-ups by calendar month ('2026-05'), oldest first */
export function monthsOf(fillups: Fillup[]): Array<[month: string, fillups: Fillup[]]> {
  const months = new Map<string, Fillup[]>();
  for (const f of fillups) {
    const month = f.date.slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), f]);
  }
  return [...months].sort(([a], [b]) => a.localeCompare(b));
}
