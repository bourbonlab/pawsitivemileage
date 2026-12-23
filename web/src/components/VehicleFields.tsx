/** The vehicle form's text fields, for adding and editing */
import type { Vehicle } from '@pawsitivemileage/sdk';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function VehicleFields({ id, vehicle }: { id: string; vehicle?: Vehicle }) {
  const field = (name: 'nickname' | 'make' | 'model' | 'year' | 'vin' | 'licensePlate', label: string, input: React.ComponentProps<typeof Input>) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`${id}-${name}`}>{label}</Label>
      <Input id={`${id}-${name}`} name={name} defaultValue={vehicle?.[name] ?? ''} {...input} />
    </div>
  );
  return (
    <>
      {field('nickname', 'Nickname', { placeholder: 'e.g. Daily Driver', required: true })}
      {field('make', 'Make', { placeholder: 'e.g. Toyota', maxLength: 100, required: true })}
      {field('model', 'Model', { placeholder: 'e.g. Camry', maxLength: 100, required: true })}
      {field('year', 'Year', { type: 'number', min: 1900, max: new Date().getFullYear() + 2, placeholder: 'e.g. 2024', required: true })}
      {field('vin', 'VIN', { maxLength: 17, placeholder: 'e.g. 1HGBH41JXMN109186' })}
      {field('licensePlate', 'License Plate', { maxLength: 20, placeholder: 'e.g. ABC-1234' })}
    </>
  );
}

/** The fields as the API takes them (an emptied VIN or plate is null, which clears it), or null while a required one is missing */
export function readVehicleFields(form: HTMLFormElement) {
  const data = new FormData(form);
  const text = (name: string) => String(data.get(name) ?? '').trim();
  const [nickname, make, model, year] = ['nickname', 'make', 'model', 'year'].map(text);
  if (!nickname || !make || !model || !year) return null;
  return { nickname, make, model, year: Number(year), vin: text('vin') || null, licensePlate: text('licensePlate') || null };
}
