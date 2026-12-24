/** The fill-up form, for adding and editing */
import { useState } from 'react';
import type { Fillup, OperationBody } from '@pawsitivemileage/sdk';
import { NotesAndFiles, SwitchField, TextField, useRecordExtras } from '@/components/RecordFields';
import { todayISO } from '@/lib/dates';

/** State of a fill-up form: `fillup`'s values, or a new one dated today */
export function useFillupForm(fillup?: Fillup) {
  const [fields, setFields] = useState({
    date: fillup?.date ?? todayISO(),
    currencySpent: fillup ? String(fillup.currencySpent) : '',
    gallonsAdded: fillup ? String(fillup.gallonsAdded) : '',
    odometerReading: fillup ? String(fillup.odometerReading) : '',
    isPartialFill: fillup?.isPartialFill ?? false,
    isBusiness: fillup?.isBusiness ?? false,
  });
  const { extras, change, files, uploading, values } = useRecordExtras(fillup);

  const entry = {
    ...fields,
    currencySpent: parseFloat(fields.currencySpent),
    gallonsAdded: parseFloat(fields.gallonsAdded),
    odometerReading: parseFloat(fields.odometerReading),
  };
  const complete = !!entry.date && ![entry.currencySpent, entry.gallonsAdded, entry.odometerReading].some(Number.isNaN);

  return {
    fields,
    set: (changes: Partial<typeof fields>) => setFields((current) => ({ ...current, ...changes })),
    extras,
    changeExtras: change,
    files,
    /** The figures as numbers (NaN where there's no number yet) */
    entry,
    complete,
    /** Complete, and no file is still uploading */
    ready: complete && !uploading,
    /** What to save, or null while a required field is missing */
    body: (): OperationBody<'createFillup'> | null => (complete ? { ...entry, ...values() } : null),
  };
}

type Props = { id: string; form: ReturnType<typeof useFillupForm> };

export function FillupDetails({ id, form: { fields, set } }: Props) {
  return (
    <>
      <TextField id={`${id}-date`} label="Date" type="date" value={fields.date} onChange={(date) => set({ date })} required />
      <TextField
        id={`${id}-spent`} label="Amount Spent ($)" type="number" inputMode="decimal" step="0.01" min="0.01" placeholder="0.00"
        value={fields.currencySpent} onChange={(currencySpent) => set({ currencySpent })} required
      />
      <TextField
        id={`${id}-gallons`} label="Gallons" type="number" inputMode="decimal" step="any" min="0.01" placeholder="0.000"
        value={fields.gallonsAdded} onChange={(gallonsAdded) => set({ gallonsAdded })} required
      />
      <TextField
        id={`${id}-odometer`} label="Odometer Reading" type="number" inputMode="decimal" step="any" min="1" placeholder="Current mileage"
        value={fields.odometerReading} onChange={(odometerReading) => set({ odometerReading })} required
      />
    </>
  );
}

export function FillupOptions({ id, vehicleId, form }: Props & { vehicleId: string }) {
  return (
    <>
      <SwitchField id={`${id}-partial`} label="Partial Fill" checked={form.fields.isPartialFill} onChange={(isPartialFill) => form.set({ isPartialFill })} />
      <SwitchField id={`${id}-business`} label="Business" checked={form.fields.isBusiness} onChange={(isBusiness) => form.set({ isBusiness })} />
      <NotesAndFiles id={id} vehicleId={vehicleId} extras={form.extras} files={form.files} onChange={form.changeExtras} placeholder="Any notes about this fillup…" />
    </>
  );
}
