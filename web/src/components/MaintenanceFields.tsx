/** The part of the maintenance form shared by adding and editing (the type is only chosen when adding) */
import { useState } from 'react';
import type { MaintenanceRecord } from '@pawsitivemileage/sdk';
import { NotesAndFiles, TextField, useRecordExtras } from '@/components/RecordFields';
import { todayISO } from '@/lib/dates';

/** State of a maintenance form: `record`'s values, or a new one dated today */
export function useMaintenanceForm(record?: MaintenanceRecord) {
  const [fields, setFields] = useState({
    datePerformed: record?.datePerformed ?? todayISO(),
    odometerAtService: record ? String(record.odometerAtService) : '',
    cost: record ? String(record.cost) : '',
  });
  // Older records have their address in `location`. It's shown as the address, so it's saved as one.
  const movesLocation = !!record?.location && !record.address;
  const { extras, change, files, uploading, values } = useRecordExtras(movesLocation ? { ...record, address: record.location } : record);

  const odometerAtService = parseFloat(fields.odometerAtService);
  const cost = parseFloat(fields.cost);
  const complete = !!fields.datePerformed && !Number.isNaN(odometerAtService) && !Number.isNaN(cost);

  return {
    fields,
    set: (changes: Partial<typeof fields>) => setFields((current) => ({ ...current, ...changes })),
    extras,
    changeExtras: change,
    files,
    /** Complete, and no file is still uploading */
    ready: complete && !uploading,
    /** What to save, or null while a required field is missing */
    body: () => (complete ? { datePerformed: fields.datePerformed, odometerAtService, cost, ...values(), ...(movesLocation && { location: null }) } : null),
  };
}

type Props = { id: string; form: ReturnType<typeof useMaintenanceForm> };

export function MaintenanceDetails({ id, form: { fields, set } }: Props) {
  return (
    <>
      <TextField id={`${id}-date`} label="Date" type="date" value={fields.datePerformed} onChange={(datePerformed) => set({ datePerformed })} required />
      <TextField
        id={`${id}-odometer`} label="Odometer at Service" type="number" inputMode="decimal" step="any" min="0" placeholder="Current mileage"
        value={fields.odometerAtService} onChange={(odometerAtService) => set({ odometerAtService })} required
      />
      <TextField
        id={`${id}-cost`} label="Cost ($)" type="number" inputMode="decimal" step="0.01" min="0" placeholder="0.00"
        value={fields.cost} onChange={(cost) => set({ cost })} required
      />
    </>
  );
}

export function MaintenanceOptions({ id, vehicleId, form }: Props & { vehicleId: string }) {
  return <NotesAndFiles id={id} vehicleId={vehicleId} extras={form.extras} files={form.files} onChange={form.changeExtras} placeholder="Any notes about this service…" />;
}
