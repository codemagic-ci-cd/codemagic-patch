/**
 * Install the fake before importing the SDK because React Native resolves the native module
 * at import time.
 */
require("./dist/fake/jest").installPatchFake();
