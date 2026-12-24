/** Form parts shared by adding and editing fill-ups and maintenance records */
import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ReceiptFiles } from '@/components/ReceiptFiles';
import { LocationPicker, type RecordLocation } from '@/components/LocationPicker';

/**
 * What both kinds of record can carry. An empty field is null rather than left out, because the
 * API keeps the stored value of a field that isn't sent.
 */
export interface RecordExtras extends RecordLocation {
  notes: string | null;
  /** The files on the record. Always sent, so an empty list removes them all. */
  receiptPhotoKeys: string[];
}

/** State of the shared fields, from a stored record or empty */
export function useRecordExtras(record?: { [K in keyof RecordExtras]?: RecordExtras[K] | null }) {
  const [extras, setExtras] = useState<RecordExtras>({
    notes: record?.notes ?? null,
    receiptPhotoKeys: record?.receiptPhotoKeys ?? [],
    locationLat: record?.locationLat ?? null,
    locationLng: record?.locationLng ?? null,
    stationName: record?.stationName ?? null,
    address: record?.address ?? null,
  });
  const [uploads, setUploads] = useState(0);
  /** Merges into the latest state: a location fix can arrive while the user types */
  const change = (changes: Partial<RecordExtras>) => setExtras((current) => ({ ...current, ...changes }));
  /** Uploads finish in any order, so each changes the latest list */
  const changeFiles = (edit: (keys: string[]) => string[]) => setExtras((current) => ({ ...current, receiptPhotoKeys: edit(current.receiptPhotoKeys) }));
  const trimmed = (text: string | null) => text?.trim() || null;
  return {
    extras,
    change,
    /** A record saved now would miss the files still uploading */
    uploading: uploads > 0,
    files: {
      keys: extras.receiptPhotoKeys,
      onAdd: (key: string) => changeFiles((keys) => [...keys, key]),
      onRemove: (key: string) => changeFiles((keys) => keys.filter((k) => k !== key)),
      onUploading: (by: 1 | -1) => setUploads((running) => running + by),
    },
    /** The fields as the API takes them */
    values: (): RecordExtras => ({ ...extras, notes: trimmed(extras.notes), stationName: trimmed(extras.stationName), address: trimmed(extras.address) }),
  };
}

type ExtrasProps = { extras: RecordExtras; onChange: (changes: Partial<RecordExtras>) => void };

export function NotesAndFiles({ id, vehicleId, extras, files, onChange, placeholder }: ExtrasProps & {
  id: string; vehicleId: string; files: ReturnType<typeof useRecordExtras>['files']; placeholder?: string;
}) {
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-notes`}>Notes</Label>
        <Textarea
          id={`${id}-notes`}
          placeholder={placeholder}
          rows={3}
          maxLength={1000}
          value={extras.notes ?? ''}
          onChange={(e) => onChange({ notes: e.target.value })}
        />
      </div>

      <div className="grid gap-1.5">
        <Label asChild><span>Receipts and Files</span></Label>
        <ReceiptFiles vehicleId={vehicleId} {...files} />
      </div>
    </>
  );
}

export function LocationFields({ extras, onChange }: ExtrasProps) {
  return <LocationPicker value={extras} onChange={onChange} />;
}

export function TextField({ id, label, value, onChange, ...input }: {
  id: string; label: string; value: string; onChange: (value: string) => void;
} & Omit<React.ComponentProps<typeof Input>, 'id' | 'value' | 'onChange'>) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} {...input} />
    </div>
  );
}

export function SwitchField({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="flex items-center justify-between">
      <Label htmlFor={id} className="cursor-pointer">{label}</Label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
