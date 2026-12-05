'use client';

import type { ReactNode } from 'react';
import { Check, X } from 'lucide-react';

export const controlClass =
  'border-border bg-card text-foreground placeholder:text-muted-foreground focus:border-ring focus:ring-ring/15 w-full rounded-[10px] border px-3 text-[13px] outline-none focus:ring-3 disabled:opacity-50';

export const selectClass = `${controlClass} h-9`;

export const textareaClass = `${controlClass} py-2 leading-5`;

export function Section({
  title,
  description,
  action,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="panel space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-foreground text-[15px] font-semibold tracking-tight">{title}</h2>
          {description && (
            <p className="text-muted-foreground mt-0.5 text-[12px] leading-5">{description}</p>
          )}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A labelled control. The `label` element wraps it, so no ids are needed. */
export function Field({
  label,
  hint,
  className = '',
  children,
}: {
  label: string;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="text-muted-foreground block">{label}</span>
      {children}
      {hint && (
        <span className="text-muted-foreground mt-1 block text-[11px] font-normal">{hint}</span>
      )}
    </label>
  );
}

/** A heading for a group of chips or controls, where a `label` would not fit. */
export function Group({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <p className="text-foreground text-[13px] font-medium">
        {label}
        {hint && <span className="text-muted-foreground ml-2 text-[12px] font-normal">{hint}</span>}
      </p>
      {children}
    </div>
  );
}

export function Chip({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors ${
        selected
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-border text-foreground hover:bg-accent'
      }`}
    >
      {selected && <Check className="size-3" />}
      {children}
    </button>
  );
}

export function Tag({
  onRemove,
  label,
  children,
}: {
  onRemove: () => void;
  label: string;
  children: ReactNode;
}) {
  return (
    <span className="bg-muted text-foreground inline-flex h-7 items-center gap-1.5 rounded-full pr-1.5 pl-3 text-[12px] font-medium">
      {children}
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${label}`}
        className="text-muted-foreground hover:text-destructive cursor-pointer rounded-full p-0.5"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

/** The floating list under a search box. */
export function Dropdown({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <div className="border-border bg-popover absolute z-20 mt-1 max-h-60 w-full overflow-y-auto rounded-[10px] border p-1.5 shadow-lg">
      <div className="flex justify-end px-2 pb-1">
        <button
          type="button"
          onClick={onClose}
          className="text-muted-foreground hover:text-foreground cursor-pointer text-[12px] font-medium"
        >
          Close
        </button>
      </div>
      {children}
    </div>
  );
}

export function DropdownOption({
  selected,
  onClick,
  children,
}: {
  selected: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`hover:bg-accent flex w-full cursor-pointer items-center justify-between rounded-[8px] px-2.5 py-1.5 text-left text-[13px] ${
        selected ? 'bg-muted text-primary font-medium' : 'text-foreground'
      }`}
    >
      <span className="flex items-center gap-2">{children}</span>
      {selected && <Check className="size-3.5" />}
    </button>
  );
}
