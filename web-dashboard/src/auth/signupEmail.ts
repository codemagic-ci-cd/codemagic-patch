// The signup email travels in the fragment so it stays out of HTTP requests.

export const MAX_EMAIL_LENGTH = 254;

// One "@", a dot in the domain, and none of the RFC 5322 "specials"
// (<>()[]\,;:") or whitespace, which only appear in quoted addresses that the
// onboarding API does not accept. Deliberately loose otherwise: the API
// already validated the address; this only rejects junk and markup.
const EMAIL_SHAPE =
  /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

// C0/C1 controls, plus zero-width and bidi-override characters that could
// make the displayed address read differently from the real one.
const UNSAFE_CHARACTERS =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\ufffd]/;

function fragmentParams(hash: string): URLSearchParams {
  return new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
}

/** The signed-up email from a `#email=…` fragment, or null when absent or unsafe. */
export function readSignupEmail(hash: string): string | null {
  const raw = fragmentParams(hash).get("email");
  if (raw === null) {
    return null;
  }
  // Form decoding turns a literal "+" into a space. Addresses never contain
  // unquoted spaces, so a space can only be an unencoded "+" (user+tag@…).
  const email = raw.replace(/ /g, "+");
  if (
    email.length > MAX_EMAIL_LENGTH ||
    UNSAFE_CHARACTERS.test(email) ||
    !EMAIL_SHAPE.test(email)
  ) {
    return null;
  }
  return email;
}

/** Whether the fragment has an `email` entry, valid or not. */
export function hasEmailInHash(hash: string): boolean {
  return fragmentParams(hash).has("email");
}

/** The fragment without its `email` entry ("" when nothing else is left). */
export function stripEmailFromHash(hash: string): string {
  const params = fragmentParams(hash);
  params.delete("email");
  const rest = params.toString();
  return rest === "" ? "" : `#${rest}`;
}
