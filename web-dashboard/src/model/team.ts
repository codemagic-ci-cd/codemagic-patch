export type TeamStatus = "active" | "disabled";

export interface Team {
  id: string;
  name: string;
  status: TeamStatus;
  createdAt: string;
  updatedAt: string;
}
