import { useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router';
import { ArrowLeft, Wrench, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { MaintenanceDetails, MaintenanceOptions, useMaintenanceForm } from '@/components/MaintenanceFields';
import { LocationFields } from '@/components/RecordFields';
import { SaveError } from '@/components/SaveError';
import { useCreateMaintenance, useMaintenanceSchemas } from '@/api/maintenance';
import { useSharedVehicles } from '@/api/sharing';
import { canEditRecords } from '@/lib/sharing';

const CUSTOM_TYPE_VALUE = '__custom__';

export default function AddMaintenancePage() {
  const { vehicleId } = useParams<{ vehicleId: string }>();
  const navigate = useNavigate();

  const createMaintenance = useCreateMaintenance(vehicleId ?? '');
  const schemasQuery = useMaintenanceSchemas(vehicleId);
  const sharedVehiclesQuery = useSharedVehicles();
  const sharedEntry = sharedVehiclesQuery.data?.find(sv => sv.vehicle.vehicleId === vehicleId);

  const activeSchemas = (schemasQuery.data ?? []).filter((s) => s.isActive);

  // Schema selection state
  const [selectedSchemaId, setSelectedSchemaId] = useState('');
  const [customTypeName, setCustomTypeName] = useState('');

  const isCustom = selectedSchemaId === CUSTOM_TYPE_VALUE;

  const form = useMaintenanceForm();

  function handleSchemaChange(value: string) {
    setSelectedSchemaId(value);
    if (value !== CUSTOM_TYPE_VALUE) {
      setCustomTypeName('');
    }
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();

    const details = form.body();
    if (!details || !selectedSchemaId || (isCustom && !customTypeName.trim())) return;

    createMaintenance.mutate(
      { ...details, ...(isCustom ? { customTypeName: customTypeName.trim() } : { schemaId: selectedSchemaId }) },
      { onSuccess: () => navigate(`/vehicles/${vehicleId}`) },
    );
  }

  const canSubmit =
    !!selectedSchemaId &&
    (!isCustom || !!customTypeName.trim()) &&
    form.complete &&
    !createMaintenance.isPending;

  if (!canEditRecords(sharedEntry?.permission)) {
    return (
      <div className="mx-auto w-full max-w-lg space-y-6 px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
        <Button variant="ghost" size="sm" asChild>
          <Link to={`/vehicles/${vehicleId}`}>
            <ArrowLeft className="size-4" /> Back to Vehicle
          </Link>
        </Button>
        <p className="py-16 text-center text-sm text-destructive" role="alert">
          You don't have permission to add maintenance records to this vehicle.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-lg space-y-6 px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
      {/* Back button */}
      <Button variant="ghost" size="sm" asChild>
        <Link to={`/vehicles/${vehicleId}`}>
          <ArrowLeft className="size-4" /> Back to Vehicle
        </Link>
      </Button>

      <div className="flex items-center gap-2">
        <Wrench className="size-6 text-primary" aria-hidden="true" />
        <h1 className="text-2xl font-bold">Add Maintenance</h1>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Maintenance type selector */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Maintenance Type</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="maint-type">Type</Label>
              <Select value={selectedSchemaId} onValueChange={handleSchemaChange}>
                <SelectTrigger id="maint-type">
                  <SelectValue placeholder="Select maintenance type…" />
                </SelectTrigger>
                <SelectContent>
                  {activeSchemas.map((schema) => (
                    <SelectItem key={schema.schemaId} value={schema.schemaId}>
                      <span className="font-medium">{schema.name}</span>
                      {schema.description && (
                        <span className="ml-1 text-muted-foreground">
                          — {schema.description}
                        </span>
                      )}
                    </SelectItem>
                  ))}
                  <SelectItem value={CUSTOM_TYPE_VALUE}>Custom…</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {isCustom && (
              <div className="grid gap-1.5">
                <Label htmlFor="maint-custom-name">Custom Type Name</Label>
                <Input
                  id="maint-custom-name"
                  placeholder="e.g. Windshield Replacement"
                  value={customTypeName}
                  onChange={(e) => setCustomTypeName(e.target.value)}
                  required
                />
              </div>
            )}
          </CardContent>
        </Card>

        {/* Required fields */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Service Details</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <MaintenanceDetails id="maint" form={form} />
          </CardContent>
        </Card>

        {/* Optional fields */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Optional</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <MaintenanceOptions id="maint" vehicleId={vehicleId ?? ''} form={form} />
          </CardContent>
        </Card>

        {/* Location (optional) */}
        <LocationFields extras={form.extras} onChange={form.changeExtras} />

        <SaveError error={createMaintenance.error} />

        {/* Submit */}
        <Button type="submit" className="w-full" disabled={!canSubmit}>
          {createMaintenance.isPending && (
            <Loader2 className="size-4 animate-spin" />
          )}
          {createMaintenance.isPending ? 'Saving…' : 'Save Maintenance'}
        </Button>
      </form>
    </div>
  );
}
