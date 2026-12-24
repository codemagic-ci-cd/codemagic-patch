export const MONTHLY_ACTIVE_DEVICES_MONTHS = 12;

export interface MonthlyActiveDevicesRow {
  activeDevices: number;
  /** "from 2026-10-03", "through 2026-11-28", both, or null for a whole month. */
  coverage: string | null;
  /** UTC calendar month, `YYYY-MM`. */
  month: string;
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Zero-fill gaps between reported months. Earlier months may predate tracking. */
export function monthlyActiveDevicesRows(response: unknown): MonthlyActiveDevicesRow[] {
  if (!isRecord(response)) return [];
  const through = parseDay(response.data_through);
  if (through === null) return [];

  const byMonth = new Map<number, { activeDevices: number; firstDay: string | null }>();
  for (const row of Array.isArray(response.months) ? response.months : []) {
    if (!isRecord(row) || typeof row.active_devices !== "number") continue;
    const month = parseMonth(row.month);
    if (month === null) continue;
    const firstDay = parseDay(row.first_day);
    byMonth.set(month, {
      activeDevices: row.active_devices,
      firstDay: firstDay === null ? null : String(row.first_day),
    });
  }
  if (byMonth.size === 0) return [];

  const listed = [...byMonth.keys()];
  const oldest = Math.min(...listed);
  const newest = Math.max(through.month, ...listed);
  const lastDayOfThroughMonth = daysInMonth(through.month);

  const rows: MonthlyActiveDevicesRow[] = [];
  for (
    let month = newest;
    month >= oldest && rows.length < MONTHLY_ACTIVE_DEVICES_MONTHS;
    month -= 1
  ) {
    const row = byMonth.get(month);
    const label = formatMonth(month);
    const notes: string[] = [];
    if (row?.firstDay != null && row.firstDay > `${label}-01`) {
      notes.push(`from ${row.firstDay}`);
    }
    if (month === through.month && through.day < lastDayOfThroughMonth) {
      notes.push(`through ${through.text}`);
    }
    rows.push({
      activeDevices: row?.activeDevices ?? 0,
      coverage: notes.length === 0 ? null : notes.join(" "),
      month: label,
    });
  }
  return rows;
}

/** Months since year 0, so stepping back a month is subtracting one. */
function parseMonth(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = MONTH.exec(value);
  return match === null ? null : Number(match[1]) * 12 + Number(match[2]) - 1;
}

function parseDay(value: unknown): { day: number; month: number; text: string } | null {
  if (typeof value !== "string") return null;
  const match = DAY.exec(value);
  if (match === null) return null;
  const month = Number(match[1]) * 12 + Number(match[2]) - 1;
  const day = Number(match[3]);
  return day > daysInMonth(month) ? null : { day, month, text: value };
}

function daysInMonth(month: number): number {
  const year = Math.floor(month / 12);
  return new Date(Date.UTC(year, (month % 12) + 1, 0)).getUTCDate();
}

function formatMonth(month: number): string {
  return `${String(Math.floor(month / 12)).padStart(4, "0")}-${String((month % 12) + 1).padStart(2, "0")}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
