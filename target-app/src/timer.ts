export function nowIso(): string {
  return new Date().toISOString();
}

export function isWeekend(date: Date = new Date()): boolean {
  const day = date.getDay();
  return day === 0 || day === 6;
}

export function daysUntilYearEnd(date: Date = new Date()): number {
  const yearEnd = new Date(date.getFullYear(), 11, 31, 23, 59, 59, 999);
  const diffMs = yearEnd.getTime() - date.getTime();
  return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
}

export function formatTimestamp(date: Date = new Date()): string {
  return date.toLocaleString();
}
