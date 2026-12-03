import * as React from "react";
import {
  Dialog as DialogPrimitive,
  DialogBackdrop,
  DialogContent as DialogContentPrimitive,
  DialogTitle as DialogTitlePrimitive,
  DialogTrigger,
} from "@ui-sdk/react/dialog";
import { cn } from "#/web/lib/utils";

export const Dialog = DialogPrimitive;
export { DialogTrigger };

export function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogTitlePrimitive>) {
  return (
    <DialogTitlePrimitive
      data-slot="dialog-title"
      className={cn("text-base font-semibold leading-none", className)}
      {...props}
    />
  );
}

export function DialogContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DialogContentPrimitive>) {
  return (
    <>
      <DialogBackdrop className="fixed inset-0 z-50 bg-black/35 opacity-100 backdrop-blur-[2px] transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0 motion-reduce:transition-none" />
      <DialogContentPrimitive
        data-slot="dialog-content"
        className={cn(
          "fixed inset-y-0 right-0 z-50 flex h-dvh w-full flex-col overflow-hidden border-l bg-card text-card-foreground shadow-2xl outline-none",
          "translate-x-0 transition-transform duration-150 data-[starting-style]:translate-x-full data-[ending-style]:translate-x-full motion-reduce:transition-none",
          "md:max-w-[720px]",
          className,
        )}
        {...props}
      >
        {children}
      </DialogContentPrimitive>
    </>
  );
}
