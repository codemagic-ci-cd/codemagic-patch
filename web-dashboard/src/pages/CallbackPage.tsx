import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { classifyProblem } from "../api/problem";
import { consumePkce } from "../auth/pkce";
import {
  CallbackProblemError,
  exchangeCallback,
  InvalidSignInStateError,
  providerDisplayName,
} from "../auth/webConfig";
import { buttonVariants } from "../components/ui/Button";
import {
  AUTH_BUTTON,
  AUTH_CARD,
  AuthBackdrop,
} from "../components/ui/AuthBackdrop";
import { CALLOUT, CALLOUT_TONE } from "../components/ui/callout";
import { MODAL_ICON, MODAL_ICON_TONE } from "../components/overlay/Modal";

export function CallbackPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [exchangeError, setExchangeError] = useState<string | null>(null);
  // StrictMode runs the mount effect twice on the same instance; the PKCE
  // stash (and the GitHub code) are single-use, so the exchange must not.
  const exchangeStartedRef = useRef(false);

  // Derived at render time (no effect setState): landing here without
  // `?code&state` and without a provider `?error=` is an invalid sign-in
  // state — the card shows immediately, before any effect runs.
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const providerError = searchParams.get("error");
  const missingParamsError =
    code === null || state === null
      ? providerError === null
        ? INVALID_STATE_MESSAGE
        : null
      : null;

  useEffect(() => {
    if (exchangeStartedRef.current) {
      return;
    }
    exchangeStartedRef.current = true;

    if (code === null || state === null) {
      if (providerError !== null) {
        // Provider denied/failed before issuing a code → login-screen banner.
        const loginParams = new URLSearchParams({ error: providerError });
        if (state !== null) {
          const returnTo = sanitizeReturnTo(consumePkce(state)?.returnTo);
          if (returnTo !== undefined) {
            loginParams.set("returnTo", returnTo);
          }
        }
        void navigate(`/login?${loginParams.toString()}`, {
          replace: true,
        });
      }
      // Otherwise the render path already shows the invalid-state card.
      return;
    }

    exchangeCallback({ code, state })
      .then(({ returnTo }) => {
        void navigate(sanitizeReturnTo(returnTo) ?? "/", { replace: true });
      })
      .catch((error: unknown) => {
        setExchangeError(callbackErrorMessage(error));
      });
  }, [code, state, providerError, navigate]);

  const errorMessage = exchangeError ?? missingParamsError;

  if (errorMessage !== null) {
    return (
      <AuthBackdrop>
        <main className={AUTH_CARD}>
          <div
            className={`${MODAL_ICON} ${MODAL_ICON_TONE.danger} mx-auto mb-[18px]`}
            // size/radius OVERRIDE MODAL_ICON's size-[42px]/rounded-[12px];
            // two conflicting utilities cannot co-apply, so the override stays
            // inline (no-merge contract — this is the one MODAL_ICON borrow).
            style={{ width: 52, height: 52, borderRadius: 14 }}
            aria-hidden="true"
          >
            <AlertIcon size={24} />
          </div>
          <h1 className="text-[23px] font-semibold tracking-[-.02em] text-fg">
            Sign-in failed
          </h1>
          <div
            className={`${CALLOUT} ${CALLOUT_TONE.danger} text-left mt-4`}
            role="alert"
          >
            <AlertIcon />
            <div>{errorMessage}</div>
          </div>
          <Link
            className={`${buttonVariants({ intent: "secondary", size: "lg", block: true })} ${AUTH_BUTTON} mt-[18px]`}
            to="/login"
          >
            <ChevronLeftIcon /> Back to sign-in
          </Link>
        </main>
      </AuthBackdrop>
    );
  }

  return (
    <AuthBackdrop>
      <main className="relative z-[2] text-center" role="status">
        <div className="spinner blue" aria-hidden="true" />
        <h2 className="text-[20px] font-semibold tracking-[-.02em] text-fg">
          Signing you in…
        </h2>
        <p className="mt-2 text-[14px] text-fg-3">
          Exchanging the authorization code for a session.
        </p>
      </main>
    </AuthBackdrop>
  );
}

const INVALID_STATE_MESSAGE = "Invalid sign-in state, try again.";

/**
 * In local dev the PKCE stash lives in sessionStorage (origin-scoped), so
 * starting sign-in on localhost and finishing on 127.0.0.1 (or vice versa)
 * silently loses it and surfaces the invalid-state error. Only on those hosts
 * is the swap possible, so scope the hint to them (production has one origin).
 */
function localhostMismatchHint(): string {
  const host = window.location.hostname;
  if (host === "localhost" || host === "127.0.0.1") {
    return " If you switched between localhost and 127.0.0.1, reopen the dashboard on the same address and sign in again.";
  }
  return "";
}

/**
 * Classify the problem before reading extensions so specific account errors take precedence.
 */
function callbackErrorMessage(error: unknown): string {
  if (error instanceof InvalidSignInStateError) {
    return INVALID_STATE_MESSAGE + localhostMismatchHint();
  }
  if (error instanceof CallbackProblemError) {
    const problem = error.problem;
    const provider = providerDisplayName(error.provider);
    switch (classifyProblem(problem)) {
      case "registration-closed":
        return "This server is invite-only — ask a team admin to invite your email, then sign in again.";
      case "account-disabled":
        return "Your account has been disabled — contact an administrator to restore access.";
      case "provider-unavailable":
        return "Sign-in temporarily unavailable — try again.";
      default:
        break;
    }
    if (problem.extensions.reason === "verified_email_required") {
      return `Sign-in failed — your ${provider} account has no confirmed primary email address. Confirm it on ${provider}, then sign in again.`;
    }
    switch (problem.status) {
      case 401:
        return "Sign-in failed — your authorization code was rejected. Try again.";
      case 409:
        return `Sign-in failed — your ${provider} identity conflicts with an existing account. Contact support.`;
      case 501:
        return "Browser sign-in is not enabled on this server — a server misconfiguration. Contact your administrator.";
      case 503:
        return "Sign-in temporarily unavailable — try again.";
      default:
        return problem.detail ?? "Sign-in failed — try again.";
    }
  }
  return "We couldn't reach the server — check your connection and try signing in again.";
}

/** Only in-app absolute paths survive (no `//host` protocol-relative escapes). */
function sanitizeReturnTo(value: string | undefined): string | undefined {
  if (
    value === undefined ||
    !value.startsWith("/") ||
    value.startsWith("//")
  ) {
    return undefined;
  }
  return value;
}

// Icon paths mirror the shared icon set (`alert`, `chevLeft`).
function AlertIcon({ size }: { size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={size === undefined ? undefined : { width: size, height: size }}
    >
      <path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.7 3.86a2 2 0 0 0-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12" y2="17" />
    </svg>
  );
}

function ChevronLeftIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="15 18 9 12 15 6" />
    </svg>
  );
}
