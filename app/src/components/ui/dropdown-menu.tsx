// shadcn/ui's dropdown menu, on Radix: arrow keys, typeahead, focus back to the button that
// opened it, and a place on screen that stays in the window. Looks in ui.css.

import type { ComponentProps } from "react";
import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { Check, ChevronRight } from "../Icons";
import { cn } from "./cn";

export const DropdownMenu = (props: ComponentProps<typeof MenuPrimitive.Root>) => <MenuPrimitive.Root data-slot="dropdown-menu" {...props} />;

export const DropdownMenuTrigger = (props: ComponentProps<typeof MenuPrimitive.Trigger>) => <MenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;

export const DropdownMenuGroup = (props: ComponentProps<typeof MenuPrimitive.Group>) => <MenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;

export const DropdownMenuRadioGroup = (props: ComponentProps<typeof MenuPrimitive.RadioGroup>) => (
  <MenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
);

export function DropdownMenuContent({ className, sideOffset = 4, ...props }: ComponentProps<typeof MenuPrimitive.Content>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Content data-slot="dropdown-menu-content" sideOffset={sideOffset} className={cn("ui-menu", className)} {...props} />
    </MenuPrimitive.Portal>
  );
}

export function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: ComponentProps<typeof MenuPrimitive.Item> & { inset?: boolean; variant?: "default" | "destructive" }) {
  return <MenuPrimitive.Item data-slot="dropdown-menu-item" data-inset={inset} data-variant={variant} className={cn("ui-menu__item", className)} {...props} />;
}

export function DropdownMenuCheckboxItem({ className, children, ...props }: ComponentProps<typeof MenuPrimitive.CheckboxItem>) {
  return (
    <MenuPrimitive.CheckboxItem data-slot="dropdown-menu-checkbox-item" className={cn("ui-menu__item ui-menu__item--check", className)} {...props}>
      <span className="ui-menu__indicator">
        <MenuPrimitive.ItemIndicator>
          <Check />
        </MenuPrimitive.ItemIndicator>
      </span>
      {children}
    </MenuPrimitive.CheckboxItem>
  );
}

export function DropdownMenuRadioItem({ className, children, ...props }: ComponentProps<typeof MenuPrimitive.RadioItem>) {
  return (
    <MenuPrimitive.RadioItem data-slot="dropdown-menu-radio-item" className={cn("ui-menu__item ui-menu__item--check", className)} {...props}>
      <span className="ui-menu__indicator">
        <MenuPrimitive.ItemIndicator>
          <Check />
        </MenuPrimitive.ItemIndicator>
      </span>
      {children}
    </MenuPrimitive.RadioItem>
  );
}

export function DropdownMenuLabel({ className, inset, ...props }: ComponentProps<typeof MenuPrimitive.Label> & { inset?: boolean }) {
  return <MenuPrimitive.Label data-slot="dropdown-menu-label" data-inset={inset} className={cn("ui-menu__label", className)} {...props} />;
}

export function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof MenuPrimitive.Separator>) {
  return <MenuPrimitive.Separator data-slot="dropdown-menu-separator" className={cn("ui-menu__separator", className)} {...props} />;
}

export function DropdownMenuShortcut({ className, ...props }: ComponentProps<"span">) {
  return <span data-slot="dropdown-menu-shortcut" className={cn("ui-menu__shortcut", className)} {...props} />;
}

/** A note at an item's end in words, like when a conversation was last added to. */
export function DropdownMenuHint({ className, ...props }: ComponentProps<"span">) {
  return <span data-slot="dropdown-menu-hint" className={cn("ui-menu__hint", className)} {...props} />;
}

export const DropdownMenuSub = (props: ComponentProps<typeof MenuPrimitive.Sub>) => <MenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />;

export function DropdownMenuSubTrigger({ className, inset, children, ...props }: ComponentProps<typeof MenuPrimitive.SubTrigger> & { inset?: boolean }) {
  return (
    <MenuPrimitive.SubTrigger data-slot="dropdown-menu-sub-trigger" data-inset={inset} className={cn("ui-menu__item", className)} {...props}>
      {children}
      <ChevronRight className="ui-menu__chevron" />
    </MenuPrimitive.SubTrigger>
  );
}

export function DropdownMenuSubContent({ className, ...props }: ComponentProps<typeof MenuPrimitive.SubContent>) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.SubContent data-slot="dropdown-menu-sub-content" className={cn("ui-menu", className)} {...props} />
    </MenuPrimitive.Portal>
  );
}

/** An item's name with a line under it saying what it does. */
export function MenuText({ name, note }: { name: string; note?: string }) {
  return (
    <span className="ui-menu__text">
      <span className="ui-menu__name">{name}</span>
      {note && <span className="ui-menu__note">{note}</span>}
    </span>
  );
}
