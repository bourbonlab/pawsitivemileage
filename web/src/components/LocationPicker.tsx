import { useState } from 'react';
import { MapPin, Navigation, Loader2, CheckCircle2, AlertCircle, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';

/** Where a record was made; null for what isn't set */
export interface RecordLocation {
  locationLat: number | null;
  locationLng: number | null;
  stationName: string | null;
  address: string | null;
}

interface LocationPickerProps {
  value: RecordLocation;
  /** Only what changed; merge it into the latest value, because a location fix can arrive while the user types */
  onChange: (changes: Partial<RecordLocation>) => void;
  className?: string;
}

type GeoStatus = 'idle' | 'loading' | 'denied' | 'unavailable' | 'error';

export function LocationPicker({ value, onChange, className }: LocationPickerProps) {
  const { locationLat: lat, locationLng: lng } = value;
  const [geoStatus, setGeoStatus] = useState<GeoStatus>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  function handleGeolocate() {
    if (!navigator.geolocation) {
      setGeoStatus('unavailable');
      setErrorMsg('Geolocation is not supported by your browser.');
      return;
    }

    setGeoStatus('loading');
    setErrorMsg(null);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setGeoStatus('idle');
        onChange({ locationLat: position.coords.latitude, locationLng: position.coords.longitude });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGeoStatus('denied');
          setErrorMsg('Location permission denied. You can enter an address manually below.');
        } else if (err.code === err.POSITION_UNAVAILABLE) {
          setGeoStatus('error');
          setErrorMsg('Location unavailable. Try entering an address manually.');
        } else {
          setGeoStatus('error');
          setErrorMsg('Could not get location. Try entering an address manually.');
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  }

  return (
    <Card className={cn(className)}>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <MapPin className="size-4" aria-hidden="true" />
          Location (Optional)
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        {/* Geolocation button */}
        <div className="grid gap-2">
          <Button
            type="button"
            variant="outline"
            className="w-full justify-start gap-2"
            onClick={handleGeolocate}
            disabled={geoStatus === 'loading'}
          >
            {geoStatus === 'loading' ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Navigation className="size-4" />
            )}
            {geoStatus === 'loading' ? 'Getting location…' : 'Use My Location'}
          </Button>

          {/* Geolocation result */}
          {lat != null && lng != null && (
            <div className="flex items-center gap-2 rounded-md bg-success/12 p-2 text-xs text-success">
              <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                Location: {lat.toFixed(5)}, {lng.toFixed(5)}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="ml-auto"
                onClick={() => onChange({ locationLat: null, locationLng: null })}
                aria-label="Remove location"
              >
                <X />
              </Button>
            </div>
          )}

          {/* Error / denied message */}
          {(geoStatus === 'denied' || geoStatus === 'unavailable' || geoStatus === 'error') &&
            errorMsg && (
              <div className="flex items-start gap-2 rounded-md bg-muted p-2 text-xs text-muted-foreground">
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>{errorMsg}</span>
              </div>
            )}
        </div>

        {/* Station name */}
        <div className="grid gap-1.5">
          <Label htmlFor="location-station">Station Name</Label>
          <Input
            id="location-station"
            type="text"
            placeholder="e.g. Shell, Costco Gas"
            maxLength={255}
            value={value.stationName ?? ''}
            onChange={(e) => onChange({ stationName: e.target.value })}
          />
        </div>

        {/* Address */}
        <div className="grid gap-1.5">
          <Label htmlFor="location-address">Address</Label>
          <Input
            id="location-address"
            type="text"
            placeholder="e.g. 123 Main St, City, State"
            maxLength={1000}
            value={value.address ?? ''}
            onChange={(e) => onChange({ address: e.target.value })}
          />
        </div>
      </CardContent>
    </Card>
  );
}
