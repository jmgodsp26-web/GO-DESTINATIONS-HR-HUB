export type ReportRange = [string, string] | null;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Turns a timeframe value into an inclusive [start, end] date range (null = all dates).
 * ytd · year:YYYY · quarter:YYYY:Q · pay:YYYY-MM:1|2 (1st–15th / 16th–end) · custom:YYYY-MM-DD:YYYY-MM-DD
 */
export function reportRange(value: string, today: string): ReportRange {
  const year = today.slice(0, 4);
  if (value === 'ytd') return [`${year}-01-01`, today];
  if (/^year:\d{4}$/.test(value)) return [`${value.slice(5)}-01-01`, `${value.slice(5)}-12-31`];
  const match = /^quarter:(\d{4}):([1-4])$/.exec(value);
  if (match) { const y = +match[1], q = +match[2]; return [`${y}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`, new Date(Date.UTC(y, q * 3, 0)).toISOString().slice(0, 10)]; }
  const pay = /^pay:(\d{4})-(\d{2}):([12])$/.exec(value);
  if (pay) { const y = +pay[1], m = +pay[2], ym = `${pay[1]}-${pay[2]}`; return pay[3] === '1' ? [`${ym}-01`, `${ym}-15`] : [`${ym}-16`, `${ym}-${lastDay(y, m)}`]; }
  const custom = /^custom:(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/.exec(value);
  if (custom && ISO.test(custom[1]) && ISO.test(custom[2])) return custom[1] <= custom[2] ? [custom[1], custom[2]] : [custom[2], custom[1]];
  return null;
}

/** The pay period (1st–15th or 16th–end) that contains a date, as a timeframe value. */
export function payPeriodOf(date: string): string {
  return `pay:${date.slice(0, 7)}:${+date.slice(8, 10) <= 15 ? 1 : 2}`;
}

/** The current pay period and the ones before it, newest first, ready for a dropdown. */
export function recentPayPeriods(today: string, count = 6): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  let y = +today.slice(0, 4), m = +today.slice(5, 7), half = +today.slice(8, 10) <= 15 ? 1 : 2;
  for (let i = 0; i < count; i++) {
    const value = `pay:${y}-${String(m).padStart(2, '0')}:${half}`;
    out.push({ value, label: `${MONTHS[m - 1]} ${half === 1 ? '1–15' : `16–${lastDay(y, m)}`}, ${y}` });
    if (half === 2) half = 1; else { half = 2; m -= 1; if (m === 0) { m = 12; y -= 1; } }
  }
  return out;
}

/** "Dec 1, 2026 – Dec 15, 2026" for a range, or "All dates". */
export function rangeLabel(range: ReportRange): string {
  if (!range) return 'All dates';
  const f = (d: string) => `${MONTHS[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}, ${d.slice(0, 4)}`;
  return range[0] === range[1] ? f(range[0]) : `${f(range[0])} – ${f(range[1])}`;
}
