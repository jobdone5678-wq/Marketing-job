export function birthDateAge(value: unknown, today = new Date()): number | null {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value || date > today) return null;
  const birthdayPassed = today.toISOString().slice(5, 10) >= value.slice(5);
  return today.getUTCFullYear() - date.getUTCFullYear() - (birthdayPassed ? 0 : 1);
}
