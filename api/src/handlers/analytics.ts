import { fillups as fillupRecords } from '../lib/records/fillups.js';
import { maintenanceRecords } from '../lib/records/maintenance.js';
import { success } from '../lib/response.js';
import { serve, type ApiRequest } from '../lib/serve.js';
import { milesIn, monthlySpending, monthsOf, periodOf, periodTotals } from '../lib/totals.js';
import { requireVehicle } from '../lib/vehicleAccess.js';

export const handler = serve('analytics', { getAnalytics, getYearOverYear, getSummaryCard });

/** GET …/analytics — series for the charts */
async function getAnalytics({ params: { vehicleId }, userId, requestId, log }: ApiRequest<'getAnalytics'>) {
  await requireVehicle(userId, vehicleId, 'read');
  log.info('Fetching analytics dashboard');

  const fillups = await fillupRecords.all(vehicleId);
  const months = monthsOf(fillups);

  return success({
    mpgOverTime: fillups.flatMap(({ date, mpg }) => (mpg == null ? [] : { date, mpg })),
    monthlySpending: monthlySpending(fillups),
    costPerMileTrend: fillups.flatMap(({ date, costPerMile }) => (costPerMile == null ? [] : { date, costPerMile })),
    pricePerGallonTrend: fillups.flatMap(({ date, pricePerGallon }) => (pricePerGallon == null ? [] : { date, pricePerGallon })),
    milesPerMonth: months.map(([month]) => ({ month, miles: milesIn(fillups, periodOf(month)) })),
    fillupFrequency: months.map(([month, fills]) => ({ month, count: fills.length })),
  }, requestId);
}

/** GET …/analytics/yoy — totals per year, oldest first, each compared with the year before it */
async function getYearOverYear({ params: { vehicleId }, userId, requestId, log }: ApiRequest<'getYearOverYear'>) {
  await requireVehicle(userId, vehicleId, 'read');
  log.info('Fetching year-over-year analytics');

  const [fillups, maintenance] = await Promise.all([fillupRecords.all(vehicleId), maintenanceRecords.all(vehicleId)]);
  const years = [...new Set([...fillups.map((f) => f.date), ...maintenance.map((m) => m.datePerformed)].map((date) => date.slice(0, 4)))].sort();
  const totals = years.map((year) => {
    const { fuelCost, gallons, averageMpg, miles, maintenanceCost } = periodTotals(fillups, maintenance, periodOf(year));
    return { year, totalSpent: fuelCost, totalGallons: gallons, averageMpg, totalMiles: miles, maintenanceCost };
  });

  const summaries = totals.map((current, i) => {
    const previous = totals[i - 1] ?? current; // the first year has nothing to compare with: flat
    const trend = (field: 'totalSpent' | 'totalGallons' | 'averageMpg' | 'totalMiles' | 'maintenanceCost') => {
      const change = (current[field] ?? 0) - (previous[field] ?? 0);
      return change > 0 ? 'up' as const : change < 0 ? 'down' as const : 'flat' as const;
    };
    return {
      ...current,
      trends: {
        totalSpent: trend('totalSpent'),
        totalGallons: trend('totalGallons'),
        averageMpg: trend('averageMpg'),
        totalMiles: trend('totalMiles'),
        maintenanceCost: trend('maintenanceCost'),
      },
    };
  });

  return success({ summaries }, requestId);
}

/** POST …/summary-card — one year's totals, for the shareable card the web draws */
async function getSummaryCard({ params: { vehicleId }, body: { year }, userId, requestId, log }: ApiRequest<'getSummaryCard'>) {
  await requireVehicle(userId, vehicleId, 'read');
  log.info(`Generating summary card for year ${year}`);

  const [fillups, maintenance] = await Promise.all([fillupRecords.all(vehicleId), maintenanceRecords.all(vehicleId)]);
  const { miles, fuelCost, averageMpg, fillupCount, maintenanceCost } = periodTotals(fillups, maintenance, periodOf(String(year)));
  return success({ year, totalMiles: miles, totalFuelCost: fuelCost, averageMpg, fillupCount, totalMaintenanceCost: maintenanceCost }, requestId);
}
