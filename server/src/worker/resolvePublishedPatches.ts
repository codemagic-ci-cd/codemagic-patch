import type { StorageAdapter } from "../adapters";
import { makePatchPublicKey } from "./artifactKeys";
import type { DesiredManifestDraft, DesiredStateDraft, ReconcileContext } from "./types";

const HEAD_CONCURRENCY = 16;

/**
 * computeDesiredState references only the patches its own job plans. The other
 * per-hash manifests it rebuilds must keep the patches earlier jobs published.
 */
export async function resolvePublishedPatches(
  desired: DesiredStateDraft,
  context: Pick<ReconcileContext, "deployment">,
  storage: StorageAdapter,
): Promise<DesiredStateDraft> {
  const deploymentKey = context.deployment.deploymentKey;
  const candidates = desired.manifests.flatMap((manifest) => {
    const { previous, root } = unplannedPatchKeys(manifest, deploymentKey);
    return [root, previous].filter((key) => key !== undefined);
  });
  const published = await findExistingKeys(candidates, storage);

  if (published.size === 0) {
    return desired;
  }

  return {
    ...desired,
    manifests: desired.manifests.map((manifest) => {
      const { previous, root } = unplannedPatchKeys(manifest, deploymentKey);
      const content = { ...manifest.content };

      if (root !== undefined && published.has(root)) {
        content.patchPublicKey = root;
      }
      if (content.previousPackageInfo && previous !== undefined && published.has(previous)) {
        content.previousPackageInfo = {
          ...content.previousPackageInfo,
          patchPublicKey: previous,
        };
      }

      return { ...manifest, content };
    }),
  };
}

/** Fallback manifests never reference a patch, so they have no candidates. */
function unplannedPatchKeys(
  manifest: DesiredManifestDraft,
  deploymentKey: string,
): { previous?: string; root?: string } {
  const { binaryVersion, content, currentPackageHash } = manifest;
  if (manifest.kind !== "primary" || currentPackageHash === null) {
    return {};
  }

  const keyTo = (
    toPackageHash: string | null | undefined,
    plannedKey: string | undefined,
  ): string | undefined =>
    toPackageHash && toPackageHash !== currentPackageHash && plannedKey === undefined
      ? makePatchPublicKey(deploymentKey, binaryVersion, toPackageHash, currentPackageHash)
      : undefined;

  return {
    previous: keyTo(
      content.previousPackageInfo?.packageHash,
      content.previousPackageInfo?.patchPublicKey,
    ),
    root: keyTo(content.targetPackageHash, content.patchPublicKey),
  };
}

async function findExistingKeys(keys: string[], storage: StorageAdapter): Promise<Set<string>> {
  const existing = new Set<string>();
  let next = 0;

  await Promise.all(
    Array.from({ length: Math.min(HEAD_CONCURRENCY, keys.length) }, async () => {
      while (next < keys.length) {
        const key = keys[next++]!;
        if (await storage.head(key)) {
          existing.add(key);
        }
      }
    }),
  );

  return existing;
}
