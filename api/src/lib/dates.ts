/** Days from one date (YYYY-MM-DD) to another: negative when `to` is earlier */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}
