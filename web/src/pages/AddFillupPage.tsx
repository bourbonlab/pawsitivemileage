import { useMemo } from 'react';
import { useParams, useNavigate, Link } from 'react-router';
import {
  ArrowLeft, Fuel, Loader2, Info,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FillupDetails, FillupOptions, useFillupForm } from '@/components/FillupFields';
import { LocationFields } from '@/components/RecordFields';
import { SaveError } from '@/components/SaveError';
import { useCreateFillup, useFillups } from '@/api/fillups';
import { useSharedVehicles } from '@/api/sharing';
import { fillupsBefore, previewMetrics } from '@/lib/metrics';
import { canEditRecords } from '@/lib/sharing';

export default function AddFillupPage() {
  const { vehicleId } = useParams<{ vehicleId: string }>();
  const navigate = useNavigate();

  const createFillup = useCreateFillup(vehicleId ?? '');
  const fillupsQuery = useFillups(vehicleId);
  const sharedVehiclesQuery = useSharedVehicles();
  const sharedEntry = sharedVehiclesQuery.data?.find(sv => sv.vehicle.vehicleId === vehicleId);

  const form = useFillupForm();
  const { entry } = form;

  const history = useMemo(() => fillupsQuery.data ?? [], [fillupsQuery.data]);

  // Live metrics preview
  const metrics = form.complete ? previewMetrics(entry, history) : null;
  const isFirstFillup = fillupsBefore(entry, history).length === 0;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const body = form.body();
    if (body) createFillup.mutate(body, { onSuccess: () => navigate(`/vehicles/${vehicleId}`) });
  }

  if (!canEditRecords(sharedEntry?.permission)) {
    return (
      <div className="mx-auto w-full max-w-lg space-y-6 px-4 py-5 sm:px-6 lg:px-8 lg:py-7">
        <Button variant="ghost" size="sm" asChild>
          <Link to={`/vehicles/${vehicleId}`}>
            <ArrowLeft className="size-4" /> Back to Vehicle
          </Link>
        </Button>
        <p className="py-16 text-center text-sm text-destructive" role="alert">
          You don't have permission to add fillups to this vehicle.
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
        <Fuel className="size-6 text-primary" aria-hidden="true" />
        <h1 className="text-2xl font-bold">Add Fillup</h1>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Required fields */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Fillup Details</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <FillupDetails id="fillup" form={form} />
          </CardContent>
        </Card>

        {/* Optional fields */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Optional</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            <FillupOptions id="fillup" vehicleId={vehicleId ?? ''} form={form} />
          </CardContent>
        </Card>

        {/* Location (optional) */}
        <LocationFields extras={form.extras} onChange={form.changeExtras} />

        {/* Metrics preview */}
        <MetricsPreview
          metrics={metrics}
          isFirstFillup={isFirstFillup}
          isPartialFill={entry.isPartialFill}
        />

        <SaveError error={createFillup.error} />

        {/* Submit */}
        <Button
          type="submit"
          className="w-full"
          disabled={!form.complete || createFillup.isPending}
        >
          {createFillup.isPending && <Loader2 className="size-4 animate-spin" />}
          {createFillup.isPending ? 'Saving…' : 'Save Fillup'}
        </Button>
      </form>
    </div>
  );
}


/* ------------------------------------------------------------------ */
/*  Metrics Preview Card                                               */
/* ------------------------------------------------------------------ */

function fmt(value: number | null, decimals = 2): string {
  if (value == null) return '—';
  return value.toFixed(decimals);
}

function MetricsPreview({
  metrics,
  isFirstFillup,
  isPartialFill,
}: {
  metrics: ReturnType<typeof previewMetrics> | null;
  isFirstFillup: boolean;
  isPartialFill: boolean;
}) {
  if (!metrics) return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Calculated Metrics</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {(isFirstFillup || isPartialFill) && (
          <div className="flex items-start gap-2 rounded-md bg-muted p-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {isFirstFillup
                ? 'First fillup — only price per gallon available.'
                : 'Partial fill — MPG will be calculated on the next full fill.'}
            </span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <MetricItem
            label="Price / Gallon"
            value={metrics.pricePerGallon != null ? `$${fmt(metrics.pricePerGallon)}` : '—'}
          />
          <MetricItem
            label="Miles Driven"
            value={metrics.milesSinceLastFillup != null ? fmt(metrics.milesSinceLastFillup, 0) : '—'}
          />
          <MetricItem
            label="MPG"
            value={metrics.mpg != null ? fmt(metrics.mpg, 1) : '—'}
          />
          <MetricItem
            label="Cost / Mile"
            value={metrics.costPerMile != null ? `$${fmt(metrics.costPerMile)}` : '—'}
          />
        </div>
      </CardContent>
    </Card>
  );
}

function MetricItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border p-2 text-center">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold">{value}</p>
    </div>
  );
}
