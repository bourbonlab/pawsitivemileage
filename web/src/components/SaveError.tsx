import { ApiError } from '@pawsitivemileage/sdk';

function explain(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'NETWORK_ERROR') return "Couldn't reach the server. Check your connection and try again.";
    // Two creates with one key: the first is still running
    if (error.code === 'CONFLICT' && error.message.includes('Idempotency-Key')) return 'Your first try is still being saved. Try again in a minute.';
    if (error.code === 'CONFLICT') return 'This was changed somewhere else after you opened it. Close it and open it again to see the current version, then make your change.';
    if (error.code !== 'INTERNAL_ERROR') return error.message;
  }
  return 'Something went wrong. Please try again.';
}

/** Why a change wasn't saved; nothing when there's no error */
export function SaveError({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="text-sm text-destructive" role="alert">{explain(error)}</p>;
}
