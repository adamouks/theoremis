// What the collaborator is doing while it works: a small spinner beside a plain sentence, e.g.
// "Checking with Lean…". The spinner is the only motion, and it only says that something is
// still running (it stops turning under prefers-reduced-motion).

import type { ReactNode } from "react";

export function Working({ children }: { children: ReactNode }) {
  return (
    <span className="working" role="status">
      <span className="spinner" aria-hidden="true" />
      <span className="working__text">{children}</span>
    </span>
  );
}
