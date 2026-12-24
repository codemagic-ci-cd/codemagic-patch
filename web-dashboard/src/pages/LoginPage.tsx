import { useEffect, useState } from "react";
import {
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router";

import { useWebConfig } from "../api/hooks/webConfig";
import { HttpProblemError } from "../api/problem";
import { useSession } from "../auth/AuthProvider";
import {
  hasEmailInHash,
  readSignupEmail,
  stripEmailFromHash,
} from "../auth/signupEmail";
import {
  classifyWebConfigError,
  isLocalDevMode,
  providerDisplayName,
  startLogin,
} from "../auth/webConfig";
import { PRODUCT_NAME } from "../branding";
import { PatchWordmark } from "../components/brand/PatchWordmark";
import {
  AUTH_BUTTON,
  AUTH_CARD,
  AuthBackdrop,
  AuthCtaContent,
} from "../components/ui/AuthBackdrop";
import { buttonVariants } from "../components/ui/Button";
import { CALLOUT, CALLOUT_TONE } from "../components/ui/callout";
import type { OAuthWebConfigProvider } from "../api/types";

const CONFIGURATION_ERROR_MESSAGE =
  "Browser sign-in is unavailable: this server is not configured for web OAuth.";
const CONFIG_FETCH_FAILED_MESSAGE =
  "Couldn't load the sign-in configuration — check your connection and try again.";
const REDIRECT_FAILED_MESSAGE =
  "Couldn't start the sign-in redirect — try again.";
const SIGNUP_SUCCESS_TITLE = "Your team is created.";
const SIGNUP_SUCCESS_EMAIL_PREFIX =
  "You can now sign in with the account that uses";

export function LoginPage() {
  const { bootStatus, isAuthenticated } = useSession();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  // Provider id of the in-flight redirect; every button disables while set.
  const [redirectingProvider, setRedirectingProvider] = useState<string | null>(
    null,
  );
  const [startError, setStartError] = useState(false);

  const configQuery = useWebConfig();

  const returnTo = sanitizeReturnTo(searchParams.get("returnTo"));
  // Authorize error bounced back via /auth/callback?error=….
  const oauthError = searchParams.get("error");
  // Signup email from the landing-page redirect (auth/signupEmail.ts). Kept in
  // state because the effect below strips it from the address bar; updated
  // during render too, since a hash-only navigation doesn't remount the page.
  const hashEmail = readSignupEmail(location.hash);
  const [signupEmail, setSignupEmail] = useState(hashEmail);
  if (hashEmail !== null && hashEmail !== signupEmail) {
    setSignupEmail(hashEmail);
  }
  useEffect(() => {
    if (!hasEmailInHash(location.hash)) {
      return;
    }
    void navigate(
      {
        pathname: location.pathname,
        search: location.search,
        hash: stripEmailFromHash(location.hash),
      },
      { replace: true },
    );
  }, [location.hash, location.pathname, location.search, navigate]);

  if (bootStatus === "ready" && isAuthenticated) {
    return <Navigate to={returnTo ?? "/"} replace />;
  }

  const handleContinue = async (provider: OAuthWebConfigProvider) => {
    if (redirectingProvider !== null) {
      return;
    }
    setStartError(false);
    setRedirectingProvider(provider.provider);
    try {
      const authorizeUrl = await startLogin(provider, returnTo);
      // Full-page navigation to the provider; the spinner stays until it
      // lands.
      window.location.assign(authorizeUrl);
    } catch {
      // WebCrypto unavailable (non-secure context) — surface and re-enable.
      setRedirectingProvider(null);
      setStartError(true);
    }
  };

  let body;
  if (bootStatus === "restoring" || configQuery.isPending) {
    body = (
      <div role="status" className="mt-7">
        <div className="spinner blue" aria-hidden="true" />
        <p className="text-fg-3 text-[13px]">
          Checking sign-in configuration…
        </p>
      </div>
    );
  } else if (configQuery.isError) {
    const behavior =
      configQuery.error instanceof HttpProblemError
        ? classifyWebConfigError(configQuery.error)
        : null;
    body = (
      <>
        <div
          className={`${CALLOUT} ${CALLOUT_TONE.danger} text-left mt-7`}
          role="alert"
        >
          <AlertIcon />
          <div>
            {behavior === "configuration-error"
              ? CONFIGURATION_ERROR_MESSAGE
              : CONFIG_FETCH_FAILED_MESSAGE}
          </div>
        </div>
        <button
          type="button"
          className={`${buttonVariants({ intent: "secondary", size: "lg", block: true })} ${AUTH_BUTTON} mt-[18px]`}
          onClick={() => {
            void configQuery.refetch();
          }}
        >
          <RefreshIcon /> Retry
        </button>
      </>
    );
  } else {
    // Local evaluation stack: same flow, but the authorize redirect lands on
    // the same-origin consent page instead of a provider — relabel accordingly.
    const localDev = isLocalDevMode(configQuery.data);
    const hasError = oauthError !== null || startError;
    const hasBanner = hasError || signupEmail !== null;
    body = (
      <>
        {signupEmail !== null ? (
          <div
            className="auth-cut mt-6 flex gap-3 bg-action-primary px-4 py-3.5 text-left text-[14px]/[1.5] text-white"
            role="status"
          >
            <CheckIcon />
            <div>
              <b className="font-bold">{SIGNUP_SUCCESS_TITLE}</b>{" "}
              {SIGNUP_SUCCESS_EMAIL_PREFIX}{" "}
              <b className="font-bold [overflow-wrap:anywhere]">
                {signupEmail}
              </b>
              .
            </div>
          </div>
        ) : null}
        {hasError ? (
          <div
            className={`${CALLOUT} ${CALLOUT_TONE.danger} text-left ${signupEmail !== null ? "mt-3" : "mt-6"}`}
            role="alert"
          >
            <AlertIcon />
            <div>
              {startError
                ? REDIRECT_FAILED_MESSAGE
                : `Sign-in didn't complete (${oauthError}). Try again.`}
            </div>
          </div>
        ) : null}
        <div
          className="flex flex-col gap-3"
          style={{ marginTop: hasBanner ? 18 : 28 }}
        >
          {configQuery.data.providers.map((provider) => (
            <ProviderButton
              key={provider.provider}
              provider={provider}
              localDev={localDev}
              isOnlyProvider={configQuery.data.providers.length === 1}
              redirecting={redirectingProvider === provider.provider}
              disabled={redirectingProvider !== null}
              onClick={() => {
                void handleContinue(provider);
              }}
            />
          ))}
        </div>
        {localDev ? (
          <p className="mt-4 text-[12px]/[1.6] text-fg-3">
            Local evaluation mode replaces provider sign-in. Authentication is
            disabled on this stack. Do not expose it.
          </p>
        ) : null}
      </>
    );
  }

  return (
    <AuthBackdrop>
      <main className={AUTH_CARD}>
        <PatchWordmark className="mb-6" />
        <h1 className="text-[23px] font-semibold tracking-[-.02em] text-fg">
          Sign in to {PRODUCT_NAME}
        </h1>

        {body}
      </main>
    </AuthBackdrop>
  );
}

/** Only in-app absolute paths survive (no `//host` protocol-relative escapes). */
function sanitizeReturnTo(value: string | null): string | undefined {
  if (value === null || !value.startsWith("/") || value.startsWith("//")) {
    return undefined;
  }
  return value;
}

/**
 * Several providers are equal choices, so they share a filled neutral button
 * and only the logo and name tell them apart. A lone provider is the page's main
 * action and keeps a filled button. Each shows the homepage's arrow hover
 * (AuthCtaContent).
 */
function providerButtonIntent(
  provider: string,
  localDev: boolean,
  isOnlyProvider: boolean,
) {
  if (localDev) {
    return "primary";
  }
  if (!isOnlyProvider) {
    return "secondary";
  }
  return provider === "github" ? "gh" : "primary";
}

function ProviderButton({
  provider,
  localDev,
  isOnlyProvider,
  redirecting,
  disabled,
  onClick,
}: {
  provider: OAuthWebConfigProvider;
  localDev: boolean;
  isOnlyProvider: boolean;
  redirecting: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  const intent = providerButtonIntent(
    provider.provider,
    localDev,
    isOnlyProvider,
  );
  return (
    <button
      type="button"
      className={`${buttonVariants({ intent, size: "lg", block: true })} ${AUTH_BUTTON} auth-cta`}
      onClick={onClick}
      disabled={disabled}
      aria-busy={redirecting}
    >
      <AuthCtaContent>
        {redirecting ? (
          <>
            <span
              className={
                intent === "secondary" ? "spinner sm blue" : "spinner sm"
              }
              aria-hidden="true"
            />{" "}
            Redirecting…
          </>
        ) : localDev ? (
          <>Sign in (local evaluation)</>
        ) : (
          <>
            <ProviderIcon provider={provider.provider} /> Continue with{" "}
            {providerDisplayName(provider.provider)}
          </>
        )}
      </AuthCtaContent>
    </button>
  );
}

/** Provider logo in the button's label color (black on the grey button). */
function ProviderIcon({ provider }: { provider: string }) {
  if (provider === "github") {
    return <GitHubIcon />;
  }
  if (provider === "bitbucket") {
    return <BitbucketIcon />;
  }
  if (provider === "gitlab") {
    return <GitLabIcon />;
  }
  return null;
}

// GitHub mark (filled, like the logo), in the button's label color.
function GitHubIcon() {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M10.01 1.22783C5.04001 1.22783 1.01001 5.25783 1.01001 10.2278C1.01001 14.2078 3.59 17.5778 7.16 18.7678C7.61 18.8478 7.78 18.5778 7.78 18.3378C7.78 18.1278 7.77002 17.4178 7.77002 16.6578C5.51002 17.0778 4.92002 16.1078 4.74002 15.5978C4.64002 15.3378 4.20001 14.5378 3.82001 14.3278C3.50001 14.1578 3.05 13.7378 3.81 13.7278C4.52 13.7178 5.02 14.3778 5.19 14.6478C6 16.0078 7.29 15.6278 7.81 15.3878C7.89 14.7978 8.13 14.4078 8.38 14.1878C6.38 13.9678 4.28 13.1878 4.28 9.74783C4.28 8.76783 4.63001 7.95784 5.20001 7.32784C5.11001 7.10784 4.80001 6.17783 5.29001 4.94783C5.29001 4.94783 6.04002 4.70783 7.77002 5.86783C8.49002 5.66783 9.25002 5.56783 10.02 5.56783C10.79 5.56783 11.55 5.66783 12.27 5.86783C13.99 4.69783 14.74 4.94783 14.74 4.94783C15.24 6.18783 14.92 7.10784 14.83 7.32784C15.4 7.95784 15.75 8.75783 15.75 9.74783C15.75 13.1978 13.65 13.9678 11.64 14.1878C11.97 14.4678 12.25 15.0078 12.25 15.8578C12.25 17.0578 12.24 18.0278 12.24 18.3278C12.24 18.5678 12.41 18.8478 12.86 18.7578C14.65 18.1578 16.2 17.0078 17.3 15.4778C18.4 13.9478 18.99 12.1078 18.99 10.2178C18.99 5.24783 14.96 1.21783 9.99002 1.21783L10.01 1.22783Z"
      />
    </svg>
  );
}

// Bitbucket mark (fill-based, like the logo): the official 24x24 bucket path.
function BitbucketIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M.778 1.213a.768.768 0 0 0-.768.892l3.263 19.81c.084.5.515.868 1.022.873H19.95a.772.772 0 0 0 .77-.646l3.27-20.03a.768.768 0 0 0-.768-.899zM14.52 15.53H9.522L8.17 8.466h7.561z" />
    </svg>
  );
}

function GitLabIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="m23.6 9.593-.033-.086L20.3.98a.851.851 0 0 0-.336-.405.875.875 0 0 0-1 .054.875.875 0 0 0-.29.44l-2.205 6.748H7.535L5.33 1.07a.857.857 0 0 0-.29-.441.875.875 0 0 0-1-.054.86.86 0 0 0-.336.405L.433 9.502l-.032.086a6.066 6.066 0 0 0 2.012 7.01l.01.009.03.02 4.977 3.727 2.462 1.863 1.5 1.132a1.009 1.009 0 0 0 1.22 0l1.5-1.132 2.461-1.863 5.006-3.75.013-.01a6.068 6.068 0 0 0 2.008-7.001Z" />
    </svg>
  );
}

function AlertIcon() {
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
      <path d="M10.3 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.7 3.86a2 2 0 0 0-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12" y2="17" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="mt-[3px] size-4 flex-none"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}

function RefreshIcon() {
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
      <polyline points="23 4 23 10 17 10" />
      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
    </svg>
  );
}
