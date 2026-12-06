import type { ComponentProps } from "react";
import { cn } from "./cn";

/** A key or a shortcut, as shadcn/ui shows one. */
export function Kbd({ className, ...props }: ComponentProps<"kbd">) {
  return <kbd data-slot="kbd" className={cn("ui-kbd", className)} {...props} />;
}
