import { useState, useEffect } from 'react';
import { ArrowUpDown, Trash2, Pencil, Wrench, Loader2, Eye } from 'lucide-react';
import { DetailPeekDialog } from '@/components/DetailPeekDialog';
import { AttachmentHints } from '@/components/FillupList';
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
import { MaintenanceDetails, MaintenanceOptions, useMaintenanceForm } from '@/components/MaintenanceFields';
import { LocationFields } from '@/components/RecordFields';
import { SaveError } from '@/components/SaveError';
import { useUpdateMaintenance } from '@/api/maintenance';
import { PaginationControls } from '@/components/PaginationControls';
import { usePagination } from '@/lib/use-pagination';
import type { MaintenanceRecord } from '@pawsitivemileage/sdk';

type SortField = 'datePerformed' | 'odometerAtService' | 'cost';

interface MaintenanceListProps {
  records: MaintenanceRecord[];
  vehicleId: string;
  onDelete: (recordId: string) => void;
  isDeleting?: boolean;
  readOnly?: boolean;
}

export function MaintenanceList({ records, vehicleId, onDelete, isDeleting, readOnly }: MaintenanceListProps) {
  const [sortField, setSortField] = useState<SortField>('datePerformed');
  const [sortAsc, setSortAsc] = useState(false);
  const [editingRecord, setEditingRecord] = useState<MaintenanceRecord | null>(null);
  const [peekingRecord, setPeekingRecord] = useState<MaintenanceRecord | null>(null);
  const [deletingRecord, setDeletingRecord] = useState<MaintenanceRecord | null>(null);

  function buildPeekData(r: MaintenanceRecord): DetailPeekData {
    return {
      title: `${r.schemaName || r.customTypeName || 'Maintenance'} — ${new Date(r.datePerformed + 'T00:00:00').toLocaleDateString()}`,
      stats: [
        { label: 'Odometer', value: r.odometerAtService.toLocaleString() },
        { label: 'Cost', value: `$${r.cost.toFixed(2)}` },
      ],
      files: r.receiptPhotoKeys,
      notes: r.notes,
      stationName: r.stationName,
      address: r.address ?? r.location,
      locationLat: r.locationLat,
      locationLng: r.locationLng,
    };
  }

  function toggleSort(field: SortField) {
    if (sortField === field) {
      setSortAsc((prev) => !prev);
    } else {
      setSortField(field);
      setSortAsc(false);
    }
  }

  const sorted = [...records].sort((a, b) => {
    const valA = a[sortField];
    const valB = b[sortField];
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

  if (!records.length) {
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-muted-foreground">
        <Wrench className="size-8" aria-hidden="true" />
        <p className="text-sm">No maintenance records yet.</p>
      </div>
    );
  }

  return (
    <>
      <div className="overflow-x-auto rounded-2xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <SortableHead label="Date" field="datePerformed" current={sortField} asc={sortAsc} onToggle={toggleSort} />
              <TableHead>Type</TableHead>
              <SortableHead label="Odometer" field="odometerAtService" current={sortField} asc={sortAsc} onToggle={toggleSort} />
              <SortableHead label="Cost" field="cost" current={sortField} asc={sortAsc} onToggle={toggleSort} />
              <TableHead className="w-20"><span className="sr-only">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {pageItems.map((r) => (
              <TableRow key={r.recordId} className="cursor-pointer" onClick={() => setPeekingRecord(r)}>
                <TableCell className="whitespace-nowrap">{new Date(r.datePerformed + 'T00:00:00').toLocaleDateString()}</TableCell>
                <TableCell>
                  <span className="flex items-center gap-2">
                    {r.schemaName || r.customTypeName || '—'}
                    <AttachmentHints record={r} />
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">{r.odometerAtService.toLocaleString()}</TableCell>
                <TableCell className="text-right tabular-nums">${r.cost.toFixed(2)}</TableCell>
                <TableCell>
                  <div className="flex gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8"
                      onClick={(e) => { e.stopPropagation(); setPeekingRecord(r); }}
                      aria-label={`View maintenance from ${new Date(r.datePerformed + 'T00:00:00').toLocaleDateString()}`}
                    >
                      <Eye className="size-4" />
                    </Button>
                    {!readOnly && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        onClick={(e) => { e.stopPropagation(); setEditingRecord(r); }}
                        aria-label={`Edit maintenance from ${new Date(r.datePerformed + 'T00:00:00').toLocaleDateString()}`}
                      >
                        <Pencil className="size-4" />
                      </Button>
                    )}
                    {!readOnly && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8 text-destructive hover:text-destructive"
                        onClick={(e) => { e.stopPropagation(); setDeletingRecord(r); }}
                        disabled={isDeleting}
                        aria-label={`Delete maintenance from ${new Date(r.datePerformed + 'T00:00:00').toLocaleDateString()}`}
                      >
                        {isDeleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
                      </Button>
                    )}
                  </div>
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

      {editingRecord && (
        <EditMaintenanceDialog record={editingRecord} vehicleId={vehicleId} onClose={() => setEditingRecord(null)} />
      )}

      {deletingRecord && (
        <DeleteRecordDialog
          title="Delete this maintenance record?"
          description={`${deletingRecord.schemaName || deletingRecord.customTypeName || 'Maintenance'}, ${new Date(deletingRecord.datePerformed + 'T00:00:00').toLocaleDateString()}, $${deletingRecord.cost.toFixed(2)}.`}
          fileCount={deletingRecord.receiptPhotoKeys?.length ?? 0}
          onConfirm={() => onDelete(deletingRecord.recordId)}
          onClose={() => setDeletingRecord(null)}
        />
      )}

      <DetailPeekDialog
        data={peekingRecord ? buildPeekData(peekingRecord) : null}
        open={!!peekingRecord}
        onOpenChange={(open) => { if (!open) setPeekingRecord(null); }}
        onEdit={readOnly ? undefined : () => { setEditingRecord(peekingRecord); setPeekingRecord(null); }}
      />
    </>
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
function EditMaintenanceDialog({ record, vehicleId, onClose }: { record: MaintenanceRecord; vehicleId: string; onClose: () => void }) {
  const form = useMaintenanceForm(record);
  const update = useUpdateMaintenance(vehicleId, record);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const body = form.body();
    if (body) update.mutate(body, { onSuccess: onClose });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Maintenance</DialogTitle>
          <DialogDescription>Update the maintenance record details.</DialogDescription>
        </DialogHeader>

        <form id="edit-maint-form" onSubmit={handleSubmit} className="grid gap-4 py-2">
          <MaintenanceDetails id="edit-maint" form={form} />
          <MaintenanceOptions id="edit-maint" vehicleId={vehicleId} form={form} />
          <LocationFields extras={form.extras} onChange={form.changeExtras} />
        </form>

        <SaveError error={update.error} />

        <DialogFooter>
          <Button type="submit" form="edit-maint-form" disabled={!form.ready || update.isPending}>
            {update.isPending && <Loader2 className="size-4 animate-spin" />}
            {update.isPending ? 'Saving…' : 'Save Changes'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
