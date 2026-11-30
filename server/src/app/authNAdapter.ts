export interface AuthNExchangeInput {
  code: string;
  codeVerifier: string;
  provider: string;
  redirectUri: string;
}

export interface OAuthProviderIdentity {
  provider: string;
  subject: string;
  /** Becomes the Patch account email; not yet canonicalized. */
  email: string;
  displayName: string | null;
  emailVerified: boolean;
  /**
   * Provider-verified addresses available at this sign-in. When set (GitHub),
   * invite-only registration and invitation fulfillment match any of them.
   * Omitted providers fall back to `email` alone.
   */
  verifiedEmails?: readonly string[];
}

export type AuthNExchangeResult =
  | {
      outcome: "success";
      identity: OAuthProviderIdentity;
    }
  | {
      outcome: "unknown_provider";
    }
  | {
      outcome: "invalid_grant";
    }
  | {
      /** The provider account has no confirmed/verified primary email. */
      outcome: "verified_email_required";
    }
  | {
      outcome: "provider_error";
      message: string;
    };

export interface AuthNAdapter {
  exchangeCode(input: AuthNExchangeInput): Promise<AuthNExchangeResult>;
}
