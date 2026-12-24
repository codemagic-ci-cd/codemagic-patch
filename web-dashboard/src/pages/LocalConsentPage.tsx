// Only local evaluation accepts an arbitrary email. The server enforces this boundary.

import { useState } from "react";

import { useWebConfig } from "../api/hooks/webConfig";
import { callbackRedirectUri, isLocalDevMode } from "../auth/webConfig";
import {
  AUTH_BUTTON,
  AUTH_CARD,
  AuthBackdrop,
  AuthCtaContent,
} from "../components/ui/AuthBackdrop";
import { buttonVariants } from "../components/ui/Button";
import { CALLOUT, CALLOUT_TONE } from "../components/ui/callout";
import { FIELD, FIELD_LABEL, INPUT, INPUT_STATE } from "../components/ui/form";

const DEFAULT_EMAIL = "local-admin@example.com";

export function LocalConsentPage() {
  const configQuery = useWebConfig();
  const [email, setEmail] = useState(DEFAULT_EMAIL);

  // Derived at render time from the authorize query (no router state).
  const params = new URLSearchParams(window.location.search);
  const state = params.get("state");
  const redirectUri = sanitizeRedirectUri(params.get("redirect_uri"));

  if (configQuery.isPending) {
    return (
      <AuthBackdrop>
        <main className="relative z-[2] text-center" role="status">
          <div className="spinner blue" aria-hidden="true" />
          <p className="mt-2 text-[14px] text-fg-3">
            Checking sign-in configuration…
          </p>
        </main>
      </AuthBackdrop>
    );
  }

  // Not the local evaluation stack (GitHub mode, unconfigured, or the config
  // fetch failed) → this route does not exist.
  if (configQuery.isError || !isLocalDevMode(configQuery.data)) {
    return (
      <AuthBackdrop>
        <main className={AUTH_CARD}>
          <h1 className="text-[23px] font-semibold tracking-[-.02em]">
            Page not found
          </h1>
          <p className="mt-2 text-[14px] text-fg-2">
            That route doesn&apos;t exist on this server.
          </p>
        </main>
      </AuthBackdrop>
    );
  }

  // Reached without authorize params — a bare navigation to the consent
  // route (a bookmark, a hand-typed URL). There is nothing to approve
  // without a pending authorize request; say that instead of an error.
  if (state === null || redirectUri === null) {
    return (
      <AuthBackdrop>
        <main className={AUTH_CARD}>
          <h1 className="text-[23px] font-semibold tracking-[-.02em]">
            Nothing to approve here
          </h1>
          <p className="mt-2 text-[14px] text-fg-2">
            This page only has work to do in the middle of a sign-in.
            Browser sign-in starts from the login screen; your CLI&apos;s login
            command opens it for you.
          </p>
          <a
            className={`${buttonVariants({ intent: "primary", size: "lg", block: true })} ${AUTH_BUTTON} auth-cta mt-6`}
            href="/login"
          >
            <AuthCtaContent>Go to sign-in</AuthCtaContent>
          </a>
        </main>
      </AuthBackdrop>
    );
  }

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = email.trim();
    if (trimmed.length === 0) {
      return;
    }
    const query = new URLSearchParams({
      code: `local:${trimmed}`,
      state,
    });
    window.location.href = `${redirectUri}?${query.toString()}`;
  };

  return (
    <AuthBackdrop>
      <main className={AUTH_CARD}>
        <h1 className="text-[23px] font-semibold tracking-[-.02em]">
          Local evaluation sign-in
        </h1>
        <p className="mt-2 text-[14px] text-fg-2">
          Enter any email to sign in as that user.
        </p>

        <div
          className={`${CALLOUT} ${CALLOUT_TONE.warn} text-left mt-6`}
          role="note"
        >
          <div>
            Authentication is disabled — anyone who can reach this instance can
            sign in. Never expose it beyond your machine.
          </div>
        </div>

        <form className="mt-6 text-left" onSubmit={handleSubmit}>
          <label className={FIELD}>
            <span className={FIELD_LABEL}>Email</span>
            <input
              className={`${INPUT} ${INPUT_STATE.normal}`}
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="off"
              required
            />
          </label>
          <button
            type="submit"
            className={`${buttonVariants({ intent: "primary", size: "lg", block: true })} ${AUTH_BUTTON} auth-cta`}
          >
            <AuthCtaContent>Sign in</AuthCtaContent>
          </button>
        </form>
      </main>
    </AuthBackdrop>
  );
}

/**
 * Only the SPA's own callback may receive the code. The allowlist is exactly
 * what buildAuthorizeUrl sends (callbackRedirectUri); anything else (foreign
 * origin, other path) would make this page an open redirector inside the
 * production bundle.
 */
function sanitizeRedirectUri(value: string | null): string | null {
  return value === callbackRedirectUri() ? value : null;
}
