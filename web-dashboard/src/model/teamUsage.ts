// Filtering, ordering, summary counts and CSV export for the managed Team
// usage report. The whole report is one response, so these run on the rows
// already loaded.

export interface TeamUsage {
  team_id: string;
  team_name: string;
  owner_emails: string[];
  /** When the team was created. Not limited to the selected month. */
  created_at: string;
  /** Earliest publish time of a shipped release. Null when the team has none. */
  first_release_at: string | null;
  /** Null when the month has no measurement. */
  active_devices: number | null;
}

export interface TeamUsageReport {
  month: string;
  first_day: string | null;
  data_through: string | null;
  teams: TeamUsage[];
}

export type TeamUsageOrder = "devices-desc" | "devices-asc" | "name";

export interface TeamUsageView {
  /** Matched against the team ID, team name and owner emails, ignoring case. */
  search: string;
  /** Keep teams with at least this many devices; null keeps every team. */
  minActiveDevices: number | null;
  order: TeamUsageOrder;
}

export interface TeamUsageSummary {
  total: number;
  /** Teams created in the selected UTC month. */
  newTeams: number;
  /** Teams that have shipped at least one published or disabled release. */
  active: number;
  /** Teams created in the selected UTC month that have shipped a release. */
  newActive: number;
  /** Sum of measured team estimates. Null when the month is unmeasured. */
  totalMau: number | null;
}

export interface WeeklySignup {
  /** Monday 00:00 UTC of the week, ISO 8601. */
  weekStart: string;
  count: number;
  partial: boolean;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

export function teamUsageSummary(
  teams: readonly TeamUsage[],
  month: string,
): TeamUsageSummary {
  const createdThisMonth = (team: TeamUsage) =>
    team.created_at.slice(0, 7) === month;
  const hasRelease = (team: TeamUsage) => team.first_release_at !== null;

  return {
    total: teams.length,
    newTeams: teams.filter(createdThisMonth).length,
    active: teams.filter(hasRelease).length,
    newActive: teams.filter(
      (team) => createdThisMonth(team) && hasRelease(team),
    ).length,
    totalMau: sumKnown(teams.map((team) => team.active_devices)),
  };
}

/** Monday-Sunday UTC range for a week start, e.g. "Dec 7 - 13" or "Nov 30 - Dec 6". */
export function formatUtcWeekRange(weekStart: string): string {
  const start = new Date(weekStart);
  const end = new Date(start.getTime() + 6 * DAY_MS);
  const startLabel = WEEK_DAY_FORMAT.format(start);
  if (start.getUTCMonth() === end.getUTCMonth()) {
    return `${startLabel} - ${end.getUTCDate()}`;
  }
  return `${startLabel} - ${WEEK_DAY_FORMAT.format(end)}`;
}

/** New teams per UTC week, from the first signup through the current week. */
export function weeklySignups(
  teams: readonly TeamUsage[],
  now: Date = new Date(),
): WeeklySignup[] {
  if (teams.length === 0) {
    return [];
  }

  const firstCreated = Math.min(
    ...teams.map((team) => Date.parse(team.created_at)),
  );
  let start = utcWeekStart(firstCreated);
  const current = utcWeekStart(now.getTime());
  // The chart needs two points. A product that is only one week old still
  // gets the empty week before its first signup.
  if (start === current) {
    start -= WEEK_MS;
  }

  const counts = new Map<number, number>();
  for (const team of teams) {
    const week = utcWeekStart(Date.parse(team.created_at));
    counts.set(week, (counts.get(week) ?? 0) + 1);
  }

  const weeks: WeeklySignup[] = [];
  for (let week = start; week <= current; week += WEEK_MS) {
    weeks.push({
      weekStart: new Date(week).toISOString(),
      count: counts.get(week) ?? 0,
      partial: week === current,
    });
  }
  return weeks;
}

function utcWeekStart(time: number): number {
  const date = new Date(time);
  const day = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
  );
  const weekday = new Date(day).getUTCDay();
  const mondayOffset = weekday === 0 ? 6 : weekday - 1;
  return day - mondayOffset * 24 * 60 * 60 * 1000;
}

function sumKnown(values: readonly (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null);
  if (known.length === 0) {
    return null;
  }
  return known.reduce((sum, value) => sum + value, 0);
}

export function viewTeamUsage(
  teams: readonly TeamUsage[],
  view: TeamUsageView,
): TeamUsage[] {
  const search = view.search.trim().toLowerCase();
  const min = view.minActiveDevices;
  const shown = teams.filter(
    (team) =>
      (min === null ||
        (team.active_devices !== null && team.active_devices >= min)) &&
      (search === "" ||
        [team.team_id, team.team_name, ...team.owner_emails].some((value) =>
          value.toLowerCase().includes(search),
        )),
  );

  return shown.sort((a, b) => {
    if (view.order !== "name" && a.active_devices !== b.active_devices) {
      // Unmeasured teams go last in either direction.
      if (a.active_devices === null) return 1;
      if (b.active_devices === null) return -1;
      return view.order === "devices-desc"
        ? b.active_devices - a.active_devices
        : a.active_devices - b.active_devices;
    }
    return (
      a.team_name.localeCompare(b.team_name) ||
      a.team_id.localeCompare(b.team_id)
    );
  });
}

export function teamUsageCsv(teams: readonly TeamUsage[]): string {
  const rows = [
    ["team_id", "team_name", "owner_emails", "active_devices"],
    ...teams.map((team) => [
      team.team_id,
      team.team_name,
      team.owner_emails.join("; "),
      team.active_devices?.toString() ?? "",
    ]),
  ];
  return rows.map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
}

function csvField(value: string): string {
  // Team names come from self-serve sign-up and the file is opened in a
  // spreadsheet, so a leading formula character is neutralized.
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
