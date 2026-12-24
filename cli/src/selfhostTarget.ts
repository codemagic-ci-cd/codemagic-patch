/**
 * Before installation succeeds there is no server URL. Key pending records and keys by SSH
 * host.
 */

import { join } from "node:path";

import {
  isFlyMapping,
  isSshMapping,
  resolveConfigHome,
  type CliConfig,
  type SelfhostEntry,
  type SelfhostFlyMapping,
  type SelfhostMapping,
  type SelfhostPendingInstall,
} from "./configStore";
import { normalizeServerUrl } from "./credentialStore";

export type SelfhostTarget = SelfhostMapping & {
  /** The URL this pairing is stored under, once one exists. */
  serverUrl?: string;
};

/** A Fly install, always found by the URL it is stored under. */
export type SelfhostFlyTarget = SelfhostFlyMapping & { serverUrl: string };

export type SelfhostTargetResolution =
  | {
      kind: "ambiguous";
      serverUrls: string[];
    }
  | {
      kind: "resolved";
      source: "argument" | "server-url" | "sole-mapping";
      target: SelfhostTarget;
    }
  | {
      kind: "resolved-fly";
      source: "server-url" | "sole-mapping";
      target: SelfhostFlyTarget;
    }
  | {
      /** The entry's `kind` belongs to a newer CLI; nothing here can act on it. */
      kind: "unsupported";
      recordedKind: string;
      serverUrl: string;
    }
  | { kind: "unpaired" };

/**
 * Reuse the key across login names on the same host. Sanitize IPv6 literals for Windows
 * filenames.
 */
export function normalizeSshHost(sshTarget: string): string {
  const withoutUser = sshTarget.includes("@")
    ? sshTarget.slice(sshTarget.lastIndexOf("@") + 1)
    : sshTarget;

  return withoutUser
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9.-]/gu, "-")
    .replaceAll(/-{2,}/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

/**
 * Where the CLI's own key for a host lives. Under the config directory rather
 * than `~/.ssh`, so the CLI never writes into the user's own SSH setup — which
 * it treats as a bootstrap channel it may read but must not own.
 */
export function resolveSelfhostKeyPath(
  env: Record<string, string | undefined>,
  sshTarget: string,
): string {
  return join(resolveConfigHome(env), "keys", normalizeSshHost(sshTarget));
}

export function resolveSelfhostTarget(input: {
  config: CliConfig;
  /** The `user@vps` argument, which always wins. */
  explicitTarget?: string;
  /** The effective server URL, from env/config/project. */
  serverUrl?: string;
}): SelfhostTargetResolution {
  const mappings = input.config.selfhost ?? {};

  if (input.explicitTarget !== undefined) {
    return resolveExplicitSshTarget(input.config, input.explicitTarget);
  }

  if (input.serverUrl !== undefined) {
    const key = safeNormalizeServerUrl(input.serverUrl);
    const mapping = key === undefined ? undefined : mappings[key];
    if (mapping !== undefined && key !== undefined) {
      return resolvedEntry(key, mapping, "server-url");
    }

    // A server URL is active but unpaired. Falling back to another mapping
    // here would run a destructive command against a server the user did not
    // name, so this is the unpaired path even when other mappings exist.
    return { kind: "unpaired" };
  }

  const entries = Object.entries(mappings);
  if (entries.length === 0) {
    return { kind: "unpaired" };
  }

  if (entries.length > 1) {
    return { kind: "ambiguous", serverUrls: entries.map(([url]) => url).sort() };
  }

  const [serverUrl, mapping] = entries[0] as [string, SelfhostEntry];
  return resolvedEntry(serverUrl, mapping, "sole-mapping");
}

/** The resolution for a typed `user@vps`, which always resolves to ssh. */
export type SshTargetResolution = Extract<
  SelfhostTargetResolution,
  { kind: "resolved" }
>;

export function resolveExplicitSshTarget(
  config: CliConfig,
  explicitTarget: string,
): SshTargetResolution {
  const sshTarget = explicitTarget.trim();
  // An explicit target still picks up a recorded key and remote path when it
  // names a host already paired — otherwise passing `user@vps` to a paired
  // server would silently fall back to the user's own SSH setup. Only ssh
  // entries can name a host; a Fly or newer entry is never compared.
  const known = Object.entries(config.selfhost ?? {}).find(
    (entry): entry is [string, SelfhostMapping] =>
      isSshMapping(entry[1]) &&
      normalizeSshHost(entry[1].sshTarget) === normalizeSshHost(sshTarget),
  );

  return {
    kind: "resolved",
    source: "argument",
    target:
      known === undefined
        ? { sshTarget }
        : { ...known[1], serverUrl: known[0], sshTarget },
  };
}

function resolvedEntry(
  serverUrl: string,
  mapping: SelfhostEntry,
  source: "server-url" | "sole-mapping",
): SelfhostTargetResolution {
  if (isSshMapping(mapping)) {
    return { kind: "resolved", source, target: { ...mapping, serverUrl } };
  }

  if (isFlyMapping(mapping)) {
    return { kind: "resolved-fly", source, target: { ...mapping, serverUrl } };
  }

  return { kind: "unsupported", recordedKind: mapping.kind, serverUrl };
}

/** The config key a pairing for this server URL is stored under. */
export function selfhostMappingKey(serverUrl: string): string {
  return safeNormalizeServerUrl(serverUrl) ?? serverUrl;
}

export function withSelfhostMapping(
  config: CliConfig,
  serverUrl: string,
  mapping: SelfhostMapping | SelfhostFlyMapping,
  options: { replace?: boolean } = {},
): CliConfig {
  const key = selfhostMappingKey(serverUrl);
  const existing = config.selfhost?.[key];
  // Retain fields written by newer CLIs when re-pairing the same kind of server. Discard
  // stale fields on a provider change or explicit registration.
  const merge =
    options.replace !== true &&
    existing !== undefined &&
    existing.kind === mapping.kind;
  const next = (merge ? { ...existing, ...mapping } : mapping) as SelfhostEntry;

  return {
    ...config,
    selfhost: { ...(config.selfhost ?? {}), [key]: next },
  };
}

export function withPendingInstall(
  config: CliConfig,
  sshTarget: string,
  record: SelfhostPendingInstall,
): CliConfig {
  return {
    ...config,
    pendingInstall: {
      ...(config.pendingInstall ?? {}),
      [normalizeSshHost(sshTarget)]: record,
    },
  };
}

export function withoutPendingInstall(
  config: CliConfig,
  sshTarget: string,
): CliConfig {
  const rest = { ...(config.pendingInstall ?? {}) };
  delete rest[normalizeSshHost(sshTarget)];

  return { ...config, pendingInstall: rest };
}

export function readPendingInstall(
  config: CliConfig,
  sshTarget: string,
): SelfhostPendingInstall | undefined {
  return config.pendingInstall?.[normalizeSshHost(sshTarget)];
}

export function withPendingOAuthRepair(
  config: CliConfig,
  sshTarget: string,
  record: SelfhostPendingInstall,
): CliConfig {
  return {
    ...withoutPendingInstall(config, sshTarget),
    pendingOAuthRepair: {
      ...(config.pendingOAuthRepair ?? {}),
      [normalizeSshHost(sshTarget)]: record,
    },
  };
}

export function withoutPendingOAuthRepair(config: CliConfig, sshTarget: string): CliConfig {
  const rest = { ...(config.pendingOAuthRepair ?? {}) };
  delete rest[normalizeSshHost(sshTarget)];
  return { ...config, pendingOAuthRepair: rest };
}

export function readPendingOAuthRepair(config: CliConfig, sshTarget: string): SelfhostPendingInstall | undefined {
  return config.pendingOAuthRepair?.[normalizeSshHost(sshTarget)];
}

/**
 * `normalizeServerUrl` throws on anything `new URL` rejects. A config file can
 * hold such a value (hand-edited, or written by a future version), and a
 * lookup is not the place to take the CLI down over it.
 */
function safeNormalizeServerUrl(serverUrl: string): string | undefined {
  try {
    return normalizeServerUrl(serverUrl);
  } catch {
    return undefined;
  }
}
