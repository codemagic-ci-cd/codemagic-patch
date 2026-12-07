// Shared chrome for the unauthenticated / mid-flow screens (login, callback,
// local-consent, CLI authorize). Page wash and card elevation follow the
// hosted homepage wireframe (cool gray canvas, soft shadow, no color blobs).
// AUTH_CARD keeps a hairline so the panel stays distinct when surface matches
// canvas.

import type { ReactNode } from "react";

export const AUTH_CARD =
  "auth-card relative z-[2] w-full max-w-[430px] rounded-sm border border-border p-[38px] text-center [animation:rise_.3s_ease_both]";

export function AuthBackdrop({ children }: { children: ReactNode }) {
  return (
    <div className="auth-backdrop relative min-h-screen place-items-center p-6 [display:grid]">
      {children}
    </div>
  );
}
