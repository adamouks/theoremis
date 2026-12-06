// The app's dialogs, on Radix's: focus moves into the dialog and stays there until it closes,
// then goes back where it was; Escape or a click outside closes it; what is behind it is out of
// reach of the keyboard and of screen readers. Unlike shadcn's DialogContent, each keeps its own
// layout: the overlay holds the dialog (Radix's scrollable overlay). A dialog that is a form
// puts the form inside it, not on it: a form can't take the dialog role. Looks in styles.css,
// under Dialogs.

import { useRef, type ComponentProps, type ReactNode } from "react";
import { Dialog as DialogPrimitive, VisuallyHidden } from "radix-ui";
import { cn } from "./cn";

export function Modal({
  onClose,
  title,
  overlayClassName,
  children,
  ...props
}: Omit<ComponentProps<typeof DialogPrimitive.Content>, "title"> & {
  onClose: () => void;
  /** The dialog's name, read out but not shown, for a dialog with no ModalTitle in it. */
  title?: string;
  overlayClassName?: string;
  children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={cn("dialog-backdrop", overlayClassName)}>
          <DialogPrimitive.Content
            ref={content}
            aria-describedby={undefined}
            // Focus goes to the dialog itself, which is read out by its title, rather than to its
            // first control: these dialogs are mostly to read, and Tab goes on to the controls.
            // One with a field to type in at once focuses it itself (autoFocus).
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              if (!content.current?.contains(document.activeElement)) content.current?.focus();
            }}
            {...props}
          >
            {title ? (
              <>
                <VisuallyHidden.Root asChild>
                  <DialogPrimitive.Title>{title}</DialogPrimitive.Title>
                </VisuallyHidden.Root>
                {children}
              </>
            ) : (
              children
            )}
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** The dialog's title as shown, an h2: its name for screen readers too. */
export const ModalTitle = DialogPrimitive.Title;
