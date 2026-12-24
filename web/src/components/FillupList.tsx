import { useState, useEffect } from 'react';
import { ArrowUpDown, Trash2, Pencil, Fuel, Loader2, Eye, MapPin, Paperclip, StickyNote } from 'lucide-react';
import { usePagination } from '@/lib/use-pagination';
import { PaginationControls } from '@/components/PaginationControls';
import { DetailPeekDialog } from '@/components/DetailPeekDialog';
import type { DetailPeekData } from '@/components/DetailPeekDialog';
import { DeleteRecordDialog } from '@/components/DeleteRecordDialog';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { FillupDetails, FillupOptions, useFillupForm } from '@/components/FillupFields';
import { LocationFields } from '@/components/RecordFields';
import { SaveError } from '@/components/SaveError';
import { useUpdateFillup } from '@/api/fillups';
import type { Fillup } from '@pawsitivemileage/sdk';

type SortField = 'date' | 'odometerReading' | 'gallonsAdded' | 'currencySpent' | 'mpg' | 'pricePerGallon';

interface FillupListProps {
  fillups: Fillup[];
  vehicleId: string;
  onDelete: (fillupId: string) => void;
  isDeleting?: boolean;
  readOnly?: boolean;
}

export function FillupList({ fillups, vehicleId, onDelete, isDeleting, readOnly }: FillupListProps) {
  const [sortField, setSortField] = useState<SortField>('date');
  const [sortAsc, setSortAsc] = useState(false);
  const [editingFillup, setEditingFillup] = useState<Fillup | null>(null);
  const [peekingFillup, setPeekingFillup] = useState<Fillup | null>(null);
  const [deletingFillup, setDeletingFillup] = useState<Fillup | null>(null);

  function buildPeekData(f: Fillup): DetailPeekData {
    const badges: DetailPeekData['badges'] = [];
    if (f.isPartialFill) badges.push({ label: 'Partial Fill', variant: 'outline' });
    if (f.isBusiness) badges.push({ label: 'Business', variant: 'secondary' });

    const extras: DetailPeekData['extras'] = [];
    if (f.milesSinceLastFillup != null) extras.push({ label: 'Miles Driven', value: f.milesSinceLastFillup.toLocaleString() });
    if (f.daysSinceLastFillup != null) extras.push({ label: 'Days Between', value: String(f.daysSinceLastFillup) });

    const stats: DetailPeekData['stats'] = [
      { label: 'Odometer', value: f.odometerReading.toLocaleString() },
      { label: 'Gallons', value: f.gallonsAdded.toFixed(3) },
      { label: 'Cost', value: `$${f.currencySpent.toFixed(2)}` },
      { label: 'MPG', value: f.mpg != null ? f.mpg.toFixed(1) : '—' },
      { label: '$ / gal', value: f.pricePerGallon != null ? `$${f.pricePerGallon.toFixed(3)}` : '—' },
      { label: '$ / mile', value: f.costPerMile != null ? `$${f.costPerMile.toFixed(2)}` : '—' },
    ];

    return {
      title: `Fillup — ${new Date(f.date + 'T00:00:00').toLocaleDateString()}`,
      stats,
      files: f.receiptPhotoKeys,
      notes: f.notes,
      stationName: f.stationName,
      address: f.address,
      locationLat: f.locationLat,
      locationLng: f.locationLng,
      badges,
      extras: extras.length > 0 ? extras : undefined,
    };
  }

  function renderActions(f: Fillup) {
    return (
      <>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={(e) => { e.stopPropagation(); setPeekingFillup(f); }}
          aria-label={`View fillup from ${new Date(f.date + 'T00:00:00').toLocaleDateString()}`}
        >
          <Eye className="size-4" />
        </Button>
        {!readOnly && (
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            onClick={(e) => { e.stopPropagation(); setEditingFillup(f); }}
            aria-label={`Edit fillup from ${new Date(f.date + 'T00:00:00').toLocaleDateString()}`}
          >
            <Pencil className="size-4" />
          </Button>
        )}
        {!readOnly && (
          <Button
            variant="ghost"
            size="icon"
            className="size-8 text-destructive hover:text-destructive"
            onClick={(e) => { e.stopPropagation(); setDeletingFillup(f); }}
            disabled={isDeleting}
            aria-label={`Delete fillup from ${new Date(f.date + 'T00:00:00').toLocaleDateString()}`}
          >
            {isDeleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
          </Button>
        )}
      </>
    );
  }

  function toggleSort(field: SortField) {
    if (sortField === field) {
      setSortAsc((prev) => !prev);
    } else {
      setSortField(field);
      setSortAsc(false);
    }
  }

  const sorted = [...fillups].sort((a, b) => {
    const valA = a[sortField];
    const valB = b[sortField];
    if (valA == null && valB == null) return 0;
    if (valA == null) return 1;
    if (valB == null) return -1;
    const cmp = valA < valB ? -1 : valA > valB ? 1 : 0;
    return sortAsc ? cmp : -cmp;
  });

  const {
    pageItems, currentPage, totalPages, pageSize,
    setPage, setPageSize, resetPage,
  } = usePagination(sorted);

  useEffect(() => {
    resetPage();
  }, [sortField, sortAsc, resetPage]);

  if (!fillups.length) {
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-muted-foreground">
        <Fuel className="size-8" aria-hidden="true" />
        <p className="text-sm">No fillups recorded yet.</p>
      </div>
    );
  }

  return (
    <>
      {/* Phones: one card per fillup instead of a sideways-scrolling table */}
      <ul className="flex flex-col gap-2 sm:hidden">
        {pageItems.map((f) => (
          <li
            key={f.fillupId}
            className="cursor-pointer rounded-2xl border bg-card px-4 py-3 transition-colors hover:border-ring/60"
            onClick={() => setPeekingFillup(f)}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold">{new Date(f.date + 'T00:00:00').toLocaleDateString()}</p>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {f.odometerReading.toLocaleString()} mi · {f.gallonsAdded.toFixed(2)} gal
                  {f.pricePerGallon != null && ` · $${f.pricePerGallon.toFixed(2)}`}
                </p>
              </div>
              <div className="shrink-0 text-right font-mono tabular-nums">
                <p className="font-semibold">${f.currencySpent.toFixed(2)}</p>
                <p className="text-xs text-brand">{f.mpg != null ? `${f.mpg.toFixed(1)} mpg` : '—'}</p>
              </div>
            </div>
            <div className="-mr-2 -mb-1 flex items-center justify-end gap-1">
              <AttachmentHints record={f} />
              {renderActions(f)}
            </div>
          </li>
        ))}
      </ul>

      <div className="hidden overflow-x-auto rounded-2xl border bg-card sm:block">
        <Table>
          <TableHeader>
            <TableRow>
              <SortableHead label="Date" field="date" current={sortField} asc={sortAsc} onToggle={toggleSort} />
              <SortableHead label="Odometer" field="odometerReading" current={sortField} asc={sortAsc} onToggle={toggleSort} />
              <SortableHead label="Gallons" field="gallonsAdded" current={sortField} asc={sortAsc} onToggle={toggleSort} />
              <SortableHead label="Cost" field="currencySpent" current={sortField} asc={sortAsc} onToggle={toggleSort} />
              <SortableHead label="MPG" field="mpg" current={sortField} asc={sortAsc} onToggle={toggleSort} />
              <SortableHead label="$/Gal" field="pricePerGallon" current={sortField} asc={sortAsc} onToggle={toggleSort} />
              <TableHead className="w-20"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pageItems.map((f) => (
              <TableRow key={f.fillupId} className="cursor-pointer" onClick={() => setPeekingFillup(f)}>
                <TableCell className="whitespace-nowrap">
                  <span className="flex items-center gap-2">
                    {new Date(f.date + 'T00:00:00').toLocaleDateString()}
                    <AttachmentHints record={f} />
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">{f.odometerReading.toLocaleString()}</TableCell>
                <TableCell className="text-right tabular-nums">{f.gallonsAdded.toFixed(2)}</TableCell>
                <TableCell className="text-right tabular-nums">${f.currencySpent.toFixed(2)}</TableCell>
                <TableCell className="text-right tabular-nums">{f.mpg != null ? f.mpg.toFixed(1) : '—'}</TableCell>
                <TableCell className="text-right tabular-nums">{f.pricePerGallon != null ? `${f.pricePerGallon.toFixed(2)}` : '—'}</TableCell>
                <TableCell>
                  <div className="flex gap-1">{renderActions(f)}                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <PaginationControls
        currentPage={currentPage}
        totalPages={totalPages}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
      />

      {editingFillup && (
        <EditFillupDialog fillup={editingFillup} vehicleId={vehicleId} onClose={() => setEditingFillup(null)} />
      )}

      {deletingFillup && (
        <DeleteRecordDialog
          title="Delete this fillup?"
          description={`${new Date(deletingFillup.date + 'T00:00:00').toLocaleDateString()}, ${deletingFillup.gallonsAdded.toFixed(3)} gal, $${deletingFillup.currencySpent.toFixed(2)}. Metrics for later fillups are recalculated.`}
          fileCount={deletingFillup.receiptPhotoKeys?.length ?? 0}
          onConfirm={() => onDelete(deletingFillup.fillupId)}
          onClose={() => setDeletingFillup(null)}
        />
      )}

      <DetailPeekDialog
        data={peekingFillup ? buildPeekData(peekingFillup) : null}
        open={!!peekingFillup}
        onOpenChange={(open) => { if (!open) setPeekingFillup(null); }}
        onEdit={readOnly ? undefined : () => { setEditingFillup(peekingFillup); setPeekingFillup(null); }}
      />
    </>
  );
}

/** Small icons saying a record has notes, a location or files worth opening */
export function AttachmentHints({ record: r }: {
  record: {
    notes?: string | null; stationName?: string | null; address?: string | null; location?: string | null;
    locationLat?: number | null; receiptPhotoKeys?: string[] | null;
  };
}) {
  const hasLocation = !!(r.stationName || r.address || r.location || r.locationLat != null);
  const files = r.receiptPhotoKeys?.length ?? 0;
  if (!r.notes && !hasLocation && !files) return null;
  return (
    <span className="flex items-center gap-1 text-muted-foreground" aria-hidden="true">
      {r.notes && <StickyNote className="size-3.5" />}
      {hasLocation && <MapPin className="size-3.5" />}
      {files > 0 && <Paperclip className="size-3.5" />}
      {files > 1 && <span className="text-xs tabular-nums">{files}</span>}
    </span>
  );
}

function SortableHead({
  label, field, current, asc, onToggle,
}: {
  label: string; field: SortField; current: SortField; asc: boolean;
  onToggle: (f: SortField) => void;
}) {
  return (
    <TableHead>
      <Button variant="ghost" size="sm" className="-ml-3 h-8" onClick={() => onToggle(field)}>
        {label}
        <ArrowUpDown className="ml-1 size-3" />
      </Button>
    </TableHead>
  );
}


/** Stays open until the change is saved, and says why when it isn't */
function EditFillupDialog({ fillup, vehicleId, onClose }: { fillup: Fillup; vehicleId: string; onClose: () => void }) {
  const form = useFillupForm(fillup);
  const update = useUpdateFillup(vehicleId, fillup);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const body = form.body();
    if (body) update.mutate(body, { onSuccess: onClose });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Fillup</DialogTitle>
          <DialogDescription>Update the fillup details. Metrics will be recalculated automatically.</DialogDescription>
        </DialogHeader>

        <form id="edit-fillup-form" onSubmit={handleSubmit} className="grid gap-4 py-2">
          <FillupDetails id="edit-fillup" form={form} />
          <FillupOptions id="edit-fillup" vehicleId={vehicleId} form={form} />
          <LocationFields extras={form.extras} onChange={form.changeExtras} />
        </form>

        <SaveError error={update.error} />

        <DialogFooter>
          <Button type="submit" form="edit-fillup-form" disabled={!form.ready || update.isPending}>
            {update.isPending && <Loader2 className="size-4 animate-spin" />}
            {update.isPending ? 'Saving…' : 'Save Changes'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
