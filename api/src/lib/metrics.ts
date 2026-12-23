import type { Fillup } from '@pawsitivemileage/contracts';

export type FillupInput = Pick<Fillup, 'date' | 'currencySpent' | 'gallonsAdded' | 'odometerReading' | 'isPartialFill'>;
export type DerivedMetrics = Pick<Fillup, 'pricePerGallon' | 'milesSinceLastFillup' | 'mpg' | 'costPerMile' | 'daysSinceLastFillup'>;

/** Totals of the partial fills since the last full one: they count towards the next full fill */
export interface PartialTotals {
  gallons: number;
  miles: number;
  spent: number;
}

const NO_PARTIALS: PartialTotals = { gallons: 0, miles: 0, spent: 0 };

/**
 * Calculate the number of days between two ISO 8601 date strings.
 * Returns a positive integer representing the absolute day difference.
 */
export function daysBetween(dateA: string, dateB: string): number {
  const a = new Date(dateA);
  const b = new Date(dateB);
  const diffMs = Math.abs(a.getTime() - b.getTime());
  return Math.round(diffMs / (1000 * 60 * 60 * 24));
}

/**
 * Calculate derived metrics for a single fillup.
 *
 * @param current - The current fillup input
 * @param previous - The previous fillup input (null for first fillup)
 * @param partials - Totals of the partial fills since the last full one
 * @returns Derived metrics for the current fillup
 *
 * Requirements: 3.2, 3.3, 3.4, 3.5
 */
export function calculateDerivedMetrics(
  current: FillupInput,
  previous: FillupInput | null,
  partials: PartialTotals = NO_PARTIALS,
): DerivedMetrics {
  // Price per gallon is always calculable (guard against division by zero)
  const pricePerGallon =
    current.gallonsAdded > 0 ? current.currencySpent / current.gallonsAdded : null;

  // First fillup — only price per gallon is available (Req 3.3)
  if (!previous) {
    return {
      pricePerGallon,
      milesSinceLastFillup: null,
      mpg: null,
      costPerMile: null,
      daysSinceLastFillup: null,
    };
  }

  const milesSinceLastFillup = current.odometerReading - previous.odometerReading;
  const daysSinceLastFillup = daysBetween(current.date, previous.date);

  // Partial fill — record miles/days but skip MPG and costPerMile (Req 3.4)
  if (current.isPartialFill) {
    return {
      pricePerGallon,
      milesSinceLastFillup,
      mpg: null,
      costPerMile: null,
      daysSinceLastFillup,
    };
  }

  // Full fill: the whole tank, so MPG and cost per mile both cover the preceding partial fills
  // (Req 3.5). Imported data can have the odometer going backwards; that has no MPG.
  const totalGallons = partials.gallons + current.gallonsAdded;
  const totalMiles = partials.miles + milesSinceLastFillup;
  const totalSpent = partials.spent + current.currencySpent;

  const mpg = totalGallons > 0 && totalMiles > 0 ? totalMiles / totalGallons : null;
  const costPerMile = totalMiles > 0 ? totalSpent / totalMiles : null;

  return {
    pricePerGallon,
    milesSinceLastFillup,
    mpg,
    costPerMile,
    daysSinceLastFillup,
  };
}

/**
 * Recalculate all derived metrics for an ordered sequence of fillups.
 *
 * Walks through the array adding up partial fills until the next full one, and calls
 * calculateDerivedMetrics for each entry. Returns a new array with updated derived metrics.
 *
 * @param fillups - Array of Fillup objects sorted by date ascending
 * @returns New array with recalculated derived metrics
 *
 * Requirements: 3.2, 3.3, 3.4, 3.5, 3.6
 */
export function recalculateAllMetrics(fillups: Fillup[]): Fillup[] {
  if (fillups.length === 0) return [];

  let partials = NO_PARTIALS;
  return fillups.map((fillup, index) => {
    const previous = index > 0 ? fillups[index - 1] : null;
    const metrics = calculateDerivedMetrics(fillup, previous, partials);

    partials = fillup.isPartialFill
      ? {
        gallons: partials.gallons + fillup.gallonsAdded,
        miles: partials.miles + (previous ? fillup.odometerReading - previous.odometerReading : 0),
        spent: partials.spent + fillup.currencySpent,
      }
      : NO_PARTIALS;

    return { ...fillup, ...metrics };
  });
}
