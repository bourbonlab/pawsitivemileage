/** A vehicle's fill-ups, with the metrics that depend on the ones before them */
import type { Fillup } from '@pawsitivemileage/contracts';
import { Failure } from '../failure.js';
import { recalculateAllMetrics } from '../metrics.js';
import { recordStore } from './store.js';

export const fillups = recordStore<Fillup>({
  table: 'FILLUPS_TABLE',
  label: 'Fillup',
  sortKeyName: 'fillupDateId',
  id: (f) => f.fillupId,
  date: (f) => f.date,
  indexKeys: (f) => ({ GSI1PK: f.userId, GSI1SK: f.date, GSI2PK: 'FILLUPS', GSI2SK: f.date }),
  // Two fill-ups on one day: the odometer says which came first, whenever they were entered
  compareSameDate: (a, b) => a.odometerReading - b.odometerReading,
  derived: {
    fields: ['pricePerGallon', 'milesSinceLastFillup', 'mpg', 'costPerMile', 'daysSinceLastFillup'],
    calculate: recalculateAllMetrics,
  },
  checkFits({ odometerReading }, previous, next) {
    if (previous && odometerReading <= previous.odometerReading) {
      throw new Failure('VALIDATION_ERROR', `Odometer reading must be greater than the previous reading of ${previous.odometerReading} (${previous.date})`);
    }
    if (next && odometerReading >= next.odometerReading) {
      throw new Failure('VALIDATION_ERROR', `Odometer reading must be less than the next reading of ${next.odometerReading} (${next.date})`);
    }
  },
});
