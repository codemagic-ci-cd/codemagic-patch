export function canonicalizeEmail(email: string): string {
  const canonical = email.trim().toLowerCase();

  if (canonical.length === 0) {
    throw new Error("email must not be empty");
  }

  return canonical;
}

/** Deduped canonical emails, preserving first-seen order. */
export function canonicalizeEmails(emails: readonly string[]): string[] {
  return [...new Set(emails.map(canonicalizeEmail))];
}

/**
 * Emails that may satisfy an invitation during OAuth sign-in: the provider's
 * verified list, or the identity email for a provider that reports only one.
 * The only place that fallback is decided — the invite-only gate and
 * invitation fulfillment both take their list from here.
 */
export function invitationEmailsForIdentity(identity: {
  email: string;
  verifiedEmails?: readonly string[];
}): string[] {
  return canonicalizeEmails(
    identity.verifiedEmails && identity.verifiedEmails.length > 0
      ? identity.verifiedEmails
      : [identity.email],
  );
}
