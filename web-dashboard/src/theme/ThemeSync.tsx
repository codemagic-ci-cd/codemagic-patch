// The blocking script handles the first paint. Keep the theme current after mount.

import { useEffect, useSyncExternalStore } from "react";

import {
  applyResolvedTheme,
  getSystemDark,
  readThemePreference,
  resolveTheme,
  subscribeSystemDark,
  subscribeThemePreference,
} from "./preference";

export function ThemeSync() {
  const preference = useSyncExternalStore(
    subscribeThemePreference,
    readThemePreference,
    () => "system" as const,
  );
  const systemDark = useSyncExternalStore(
    subscribeSystemDark,
    getSystemDark,
    () => false,
  );

  useEffect(() => {
    applyResolvedTheme(resolveTheme(preference, systemDark));
  }, [preference, systemDark]);

  return null;
}
