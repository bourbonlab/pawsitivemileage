import { describe, it, expect } from 'vitest';
import { previewMetrics, type PreviewFillup } from '../../src/lib/metrics';

const fill = (date: string, odometerReading: number, over: Partial<PreviewFillup> = {}): PreviewFillup => ({
  date, odometerReading, currencySpent: 40, gallonsAdded: 10, isPartialFill: false, ...over,
});
const priceOnly = { pricePerGallon: 4, milesSinceLastFillup: null, mpg: null, costPerMile: null };
const nothing = { ...priceOnly, pricePerGallon: null };

describe('previewMetrics', () => {
  it('calculates all metrics from the previous fill-up', () => {
    expect(previewMetrics(fill('2024-08-29', 44945), [fill('2024-08-08', 44745)]))
      .toEqual({ pricePerGallon: 4, milesSinceLastFillup: 200, mpg: 20, costPerMile: 0.2 });
  });

  it('has only the price for a first fill-up, or an odometer that did not advance', () => {
    expect(previewMetrics(fill('2024-08-08', 44800), [])).toEqual(priceOnly);
    expect(previewMetrics(fill('2024-08-08', 44800), [fill('2024-08-01', 44800)])).toEqual(priceOnly);
    expect(previewMetrics(fill('2024-08-08', 44700), [fill('2024-08-01', 44800)])).toEqual(priceOnly);
  });

  it.each([{ gallonsAdded: 0 }, { gallonsAdded: -5 }, { currencySpent: 0 }])('shows nothing for %o', (over) => {
    expect(previewMetrics(fill('2024-08-08', 44800, over), [fill('2024-08-01', 44000)])).toEqual(nothing);
  });

  it('counts a forgotten fill-up from the one before its date, not the latest', () => {
    const history = [fill('2026-03-01', 2000), fill('2026-01-01', 1000)];
    expect(previewMetrics(fill('2026-02-01', 1500), history)).toMatchObject({ milesSinceLastFillup: 500, mpg: 50 });
  });

  it('counts a second fill-up on the same day from the first', () => {
    expect(previewMetrics(fill('2026-01-01', 1300), [fill('2026-01-01', 1000)])).toMatchObject({ milesSinceLastFillup: 300, mpg: 30 });
  });

  it('a partial fill has miles but no MPG', () => {
    expect(previewMetrics(fill('2026-01-10', 1250, { isPartialFill: true }), [fill('2026-01-01', 1000)]))
      .toEqual({ pricePerGallon: 4, milesSinceLastFillup: 250, mpg: null, costPerMile: null });
  });

  it('a full fill covers the partial fills since the last full one, as the API does', () => {
    const history = [
      fill('2025-12-20', 700, { isPartialFill: true }), // before the last full fill: not counted
      fill('2026-01-01', 1000),
      fill('2026-01-10', 1250, { isPartialFill: true, currencySpent: 20, gallonsAdded: 5 }),
    ];
    // 300 miles, 15 gallons, $60
    expect(previewMetrics(fill('2026-01-20', 1300), history))
      .toEqual({ pricePerGallon: 4, milesSinceLastFillup: 50, mpg: 20, costPerMile: 0.2 });
  });
});
