import type { Fillup } from '@pawsitivemileage/sdk';

/**
 * Live preview of a new fill-up's metrics, before it's saved. Gives the same numbers as the API
 * (api/src/lib/metrics.ts): counted from the fill-up before it by date, and for a full fill over
 * the whole tank, including the partial fills since the last full one.
 */

export type PreviewFillup = Pick<Fillup, 'date' | 'currencySpent' | 'gallonsAdded' | 'odometerReading' | 'isPartialFill'>;

export interface PreviewMetrics {
  pricePerGallon: number | null;
  milesSinceLastFillup: number | null;
  mpg: number | null;
  costPerMile: number | null;
}

/** The fill-ups before `entry`, oldest first. On the same day, a lower odometer came first. */
export function fillupsBefore(entry: Pick<PreviewFillup, 'date' | 'odometerReading'>, history: PreviewFillup[]): PreviewFillup[] {
  return history
    .filter((f) => f.date < entry.date || (f.date === entry.date && f.odometerReading < entry.odometerReading))
    .sort((a, b) => a.date.localeCompare(b.date) || a.odometerReading - b.odometerReading);
}

export function previewMetrics(entry: PreviewFillup, history: PreviewFillup[]): PreviewMetrics {
  const { currencySpent, gallonsAdded, odometerReading } = entry;

  // Guard against division by zero / invalid inputs
  if (gallonsAdded <= 0 || currencySpent <= 0) {
    return { pricePerGallon: null, milesSinceLastFillup: null, mpg: null, costPerMile: null };
  }

  const pricePerGallon = currencySpent / gallonsAdded;
  const earlier = fillupsBefore(entry, history);
  const previous = earlier[earlier.length - 1] as PreviewFillup | undefined;

  if (!previous || odometerReading <= previous.odometerReading) {
    // First fillup or invalid odometer — only price per gallon available
    return { pricePerGallon, milesSinceLastFillup: null, mpg: null, costPerMile: null };
  }

  const milesSinceLastFillup = odometerReading - previous.odometerReading;
  if (entry.isPartialFill) return { pricePerGallon, milesSinceLastFillup, mpg: null, costPerMile: null };

  // The tank started at the last full fill (or the first fill-up on record)
  const lastFull = earlier.map((f) => f.isPartialFill).lastIndexOf(false);
  const partials = earlier.slice(lastFull + 1);
  const miles = odometerReading - earlier[Math.max(lastFull, 0)].odometerReading;
  const gallons = partials.reduce((sum, f) => sum + f.gallonsAdded, gallonsAdded);
  const spent = partials.reduce((sum, f) => sum + f.currencySpent, currencySpent);

  return {
    pricePerGallon,
    milesSinceLastFillup,
    mpg: miles > 0 ? miles / gallons : null,
    costPerMile: miles > 0 ? spent / miles : null,
  };
}
