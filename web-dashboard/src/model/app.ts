import type { AppPlatform } from "./platform";

export interface App {
  id: string;
  teamId: string;
  name: string;
  requireCodeSigning: boolean;
  /**
   * Which framework the app is built with — `react-native` / `capacitor` on
   * stock servers, but any value the server accepts (model/framework.ts).
   */
  framework: string;
  /** null: not set (model/platform.ts). */
  platform: AppPlatform | null;
  createdAt: string;
  updatedAt: string;
}
