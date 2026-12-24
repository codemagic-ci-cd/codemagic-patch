#!/usr/bin/env node
// The copy and sync hooks run after Capacitor populates the platform's web directory.
const path = require('node:path');

const entry = path.join(__dirname, '..', 'dist', 'build-tools', 'cli.js');
let main;
try {
  ({ main } = require(entry));
} catch (error) {
  // A published package always has dist/. A checkout of the SDK installed by path has
  // it only after a build, and the loader's own error would not say so.
  if (error.code !== 'MODULE_NOT_FOUND' || !String(error.message).includes(entry)) throw error;
  console.error(`[codemagic-patch] error: ${entry} is missing. Build @codemagic/capacitor-patch (yarn build) before running the Capacitor CLI.`);
  process.exit(1);
}

process.exitCode = main();
