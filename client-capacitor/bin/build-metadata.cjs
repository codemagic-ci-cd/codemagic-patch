#!/usr/bin/env node
// Writes CodemagicPatchBuild.json into the web directory the Capacitor CLI has just
// filled. The package's own `capacitor:copy:after` and `capacitor:sync:after` scripts
// run this, so an app needs no script of its own; in an Nx workspace, where the
// Capacitor CLI reads hooks from the workspace root instead, the root package.json
// runs it as `codemagic-patch-build-metadata`. It takes no arguments: the app and the
// platform come from the environment the Capacitor CLI gives a hook.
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
