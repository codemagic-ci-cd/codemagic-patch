import { registerPlugin } from '@capacitor/core';

import type { CodemagicPatchPlugin } from './definitions';

const CodemagicPatch = registerPlugin<CodemagicPatchPlugin>('CodemagicPatch', {
  web: () => import('./web').then((m) => new m.CodemagicPatchWeb()),
});

export default CodemagicPatch;
