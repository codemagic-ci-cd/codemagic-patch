import { useQuery } from "@tanstack/react-query";

import { authenticatedRequest } from "../client";

interface TeamMau {
  team_id: string;
  team_name: string;
  active_devices: number | null;
}

interface TeamMauReport {
  month: string;
  first_day: string | null;
  data_through: string | null;
  teams: TeamMau[];
}

const BASE_PATH = "/server/team-mau";
const REPORT_KEY = ["team-mau", "report"];

export function useTeamMauAccess(enabled: boolean) {
  return useQuery({
    queryKey: ["team-mau", "access"],
    queryFn: async ({ signal }) => {
      await authenticatedRequest<void>({
        method: "GET",
        path: `${BASE_PATH}/access`,
        signal,
      });
      return true;
    },
    enabled,
    retry: false,
    staleTime: 5 * 60_000,
  });
}

export function useTeamMau(month: string) {
  return useQuery({
    queryKey: [...REPORT_KEY, month],
    queryFn: ({ signal }) =>
      authenticatedRequest<TeamMauReport>({
        method: "GET",
        path: `${BASE_PATH}?month=${encodeURIComponent(month)}`,
        signal,
      }),
    retry: false,
  });
}
