// shadcn/ui's button, on its own variants and sizes. Its looks are in ui.css, keyed on
// data-variant and data-size as shadcn's own are.

import type { ComponentProps } from "react";
import { Slot } from "radix-ui";
import { cn } from "./cn";

export type ButtonVariant = "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
export type ButtonSize = "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg";

export interface ButtonProps extends ComponentProps<"button"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Puts the button's looks on its one child instead, a link for instance. */
  asChild?: boolean;
}

export function Button({ className, variant = "default", size = "default", asChild = false, type, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn("ui-button", className)}
      // A button in a form only submits it when it says so.
      type={asChild ? undefined : (type ?? "button")}
      {...props}
    />
  );
}
