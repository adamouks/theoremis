import type { ComponentProps } from "react";
import { cn } from "./cn";

export type BadgeVariant = "default" | "secondary" | "destructive" | "outline";

/** shadcn/ui's badge: a short label in a pill. */
export function Badge({ className, variant = "default", ...props }: ComponentProps<"span"> & { variant?: BadgeVariant }) {
  return <span data-slot="badge" data-variant={variant} className={cn("ui-badge", className)} {...props} />;
}
