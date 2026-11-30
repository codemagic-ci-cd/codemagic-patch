export interface DeliveryChangeRelease {
  id: string;
  label: string;
}

/** One entry of `delivery_changes` from the binary-versions routes. */
export interface DeliveryChange {
  binaryVersion: string;
  head: {
    before: DeliveryChangeRelease | null;
    after: DeliveryChangeRelease | null;
  };
  fallback: {
    before: DeliveryChangeRelease | null;
    after: DeliveryChangeRelease | null;
  };
}

/**
 * What a delivery change means for devices, as a lowercase clause without a
 * trailing period. The CLI and the dashboard both show this text, so a
 * consequence is worded once.
 */
export function describeDeliveryChange(change: DeliveryChange): string {
  const version = change.binaryVersion;
  const headBefore = change.head.before;
  const headAfter = change.head.after;

  if (headBefore === null && headAfter !== null) {
    return `delivers release ${headAfter.label} to devices on ${version}`;
  }
  if (headBefore !== null && headAfter === null) {
    return `stops offering ${headBefore.label} to devices on ${version}; devices running it revert to the embedded bundle`;
  }
  if (headBefore !== null && headAfter !== null && headBefore.id !== headAfter.id) {
    return `moves devices on ${version} from ${headBefore.label} to ${headAfter.label}`;
  }

  // The head stayed, so the change is in what devices outside its rollout get.
  const headLabel = headAfter?.label ?? "the current release";
  const fallbackBefore = change.fallback.before;
  const fallbackAfter = change.fallback.after;
  if (fallbackBefore !== null && fallbackAfter !== null) {
    return `devices on ${version} outside the rollout of ${headLabel} now receive ${fallbackAfter.label} instead of ${fallbackBefore.label}`;
  }
  if (fallbackBefore !== null) {
    return `devices on ${version} outside the rollout of ${headLabel} no longer receive ${fallbackBefore.label}`;
  }
  if (fallbackAfter !== null) {
    return `devices on ${version} outside the rollout of ${headLabel} now receive ${fallbackAfter.label}`;
  }
  return `updates rollout delivery for devices on ${version}`;
}

export interface ChainChangeRelease {
  id: string;
  isMandatory: boolean;
  label: string;
}

/** One entry of `reconcile.chain_changes` from the binary-versions routes. */
export interface ChainChange {
  binaryVersion: string;
  added: ChainChangeRelease[];
  removed: ChainChangeRelease[];
}

/**
 * One lowercase clause without a trailing period per release that joins or
 * leaves the updates behind a version's head and fallback, removed first.
 */
export function describeChainChange(change: ChainChange): string[] {
  const version = change.binaryVersion;
  return [
    ...change.removed.map((release) =>
      release.isMandatory
        ? `release ${release.label} (mandatory) leaves the updates for ${version}; it no longer makes the update mandatory for devices on older packages`
        : `release ${release.label} leaves the updates for ${version}`,
    ),
    ...change.added.map((release) =>
      release.isMandatory
        ? `release ${release.label} (mandatory) joins the updates for ${version}; the update becomes mandatory for devices on older packages`
        : `release ${release.label} joins the updates for ${version}`,
    ),
  ];
}
