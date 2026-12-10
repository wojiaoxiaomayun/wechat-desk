import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

function FieldGroup({ className, ...props }: ComponentProps<"div">) {
  return (
    <div data-slot="field-group" className={cn("flex w-full flex-col gap-5", className)} {...props} />
  );
}

function Field({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      role="group"
      data-slot="field"
      className={cn("group/field flex w-full flex-col gap-2 data-invalid:text-destructive", className)}
      {...props}
    />
  );
}

function FieldLabel({ className, ...props }: ComponentProps<"label">) {
  return (
    <label
      data-slot="field-label"
      className={cn("text-sm leading-snug font-medium group-data-disabled/field:opacity-50", className)}
      {...props}
    />
  );
}

function FieldError({ className, ...props }: ComponentProps<"p">) {
  return (
    <p role="alert" data-slot="field-error" className={cn("text-sm text-destructive", className)} {...props} />
  );
}

export { Field, FieldError, FieldGroup, FieldLabel };
