#!/usr/bin/env node
// Use the synced JSON settings because this standalone check has no TypeScript loader.
import { readFileSync } from 'node:fs';

import { checkDeploymentKeys } from '../dist/esm/checkDeploymentKeys.js';
import { checkMaxLaunchAttempts } from '../dist/esm/checkMaxLaunchAttempts.js';

const configPath = process.argv[2] ?? 'capacitor.config.json';

let config;
try {
  config = JSON.parse(readFileSync(configPath, 'utf8'));
} catch (error) {
  console.error(`codemagic-patch-check-config: could not read/parse "${configPath}": ${error.message}`);
  console.error(
    'Point this at a resolved JSON config — e.g. capacitor.config.json, or a synced native copy such as ' +
      'android/app/src/main/assets/capacitor.config.json — not a capacitor.config.ts source file.',
  );
  process.exit(1);
}

const failures = [checkDeploymentKeys(config), checkMaxLaunchAttempts(config)].filter((result) => !result.ok);
if (failures.length > 0) {
  for (const failure of failures) {
    console.error(failure.message);
  }
  process.exit(1);
}

console.log(
  'codemagic-patch-check-config: OK — no shared deploymentKey between iOS and Android, and any maxLaunchAttempts is valid.',
);
