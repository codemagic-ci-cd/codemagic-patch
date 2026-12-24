import type { ReactNode } from "react";

export const AUTH_CARD =
  "auth-card relative z-[2] w-full max-w-[430px] border border-border p-[38px] text-center [animation:rise_.3s_ease_both]";

/**
 * Layout classes appended to `buttonVariants(...)` on auth screens: fixed
 * 50px height plus the cut corner. Use with a filled intent (primary, gh,
 * secondary); the cut would slice through a ghost button's border.
 */
export const AUTH_BUTTON = "auth-cut h-[50px]";

/**
 * Inner markup of a call-to-action button on auth screens (homepage style):
 * the label on the left and a chevron on the right. On hover/focus the label
 * slides out to the left and the arrow glides to the centre while its tail
 * grows (`.auth-cta*` in app.css). Add `auth-cta` to the button.
 */
export function AuthCtaContent({ children }: { children: ReactNode }) {
  return (
    <>
      <span className="auth-cta-label">{children}</span>
      <span className="auth-cta-icon" aria-hidden="true">
        <svg viewBox="0 0 16 16">
          <path className="auth-cta-tail" d="M2 8h10" />
          <path d="M9 4l4 4-4 4" />
        </svg>
      </span>
    </>
  );
}

export function AuthBackdrop({ children }: { children: ReactNode }) {
  return (
    <div className="auth-backdrop relative min-h-screen place-items-center p-6 [display:grid]">
      {children}
    </div>
  );
}
