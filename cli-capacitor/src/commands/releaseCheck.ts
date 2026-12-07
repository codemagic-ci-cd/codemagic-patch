import { resolveServerUrl } from "../api";
import { assertCanAuthenticate, type ApiTarget } from "../authenticatedRequest";
import { assertExplicitBinaryVersion } from "../binaryVersion";
import {
  CONNECTION_FLAGS,
  DEPLOYMENT_SELECTOR_FLAGS,
  DEPLOYMENT_USAGE,
  FORMAT_FLAG,
  readDeploymentSelector,
  readString,
  requireString,
  type CommandDefinition,
} from "../command";
import {
  renderReleaseCheckReport,
  requestReleasePreviewRequired,
} from "../releasePreview";
import { resolveDeploymentTarget } from "../resolveNames";
import { readRsaPrivateKeyFile } from "../signing";

export const releaseCheck: CommandDefinition = {
  flags: [
    {
      help: "Exact native app version the release is for, e.g. 1.4.0",
      name: "target-binary-version",
      type: "string",
      value: "version",
    },
    ...DEPLOYMENT_SELECTOR_FLAGS,
    {
      help: "RSA private key (PEM) to check code-signing readiness against apps that require signing",
      name: "private-key-path",
      type: "string",
      value: "path",
    },
    ...CONNECTION_FLAGS,
    FORMAT_FLAG,
  ],
  notes: [
    "Checks deployment release eligibility (release gates, active rollout, code signing,",
    "active release job, deploy permissions, and registered binary version / embedded bundle",
    "status) without archiving or uploading a bundle.",
  ],
  path: ["release", "check"],
  run: async (values, deps) => {
    const targetBinaryVersion = requireString(values, "target-binary-version");
    assertExplicitBinaryVersion(targetBinaryVersion);

    const deploymentSelector = readDeploymentSelector(values);
    const privateKeyPath = readString(values, "private-key-path");
    if (privateKeyPath !== undefined) {
      await readRsaPrivateKeyFile(privateKeyPath);
    }

    const serverUrl = resolveServerUrl(readString(values, "server-url"), deps.env);
    const token = readString(values, "token");
    const target: ApiTarget = {
      serverUrl,
      ...(token !== undefined ? { token } : {}),
    };
    await assertCanAuthenticate(deps, target);

    const deploymentId =
      "deploymentId" in deploymentSelector
        ? deploymentSelector.deploymentId
        : (await resolveDeploymentTarget(deps, target, deploymentSelector))
            .deploymentId;

    const preview = await requestReleasePreviewRequired(deps, target, {
      deploymentId,
      signed: privateKeyPath !== undefined,
      targetBinaryVersion,
    });

    return {
      exitCode: preview.eligible ? 0 : 1,
      json: preview,
      kind: "report",
      text: renderReleaseCheckReport(preview, targetBinaryVersion),
    };
  },
  summary:
    "Check whether a release can be deployed without archiving or uploading a bundle",
  usage: `--target-binary-version <version> ${DEPLOYMENT_USAGE} [flags]`,
};
