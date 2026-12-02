import type { ReactNode } from 'react';
import { Inbox, AlertCircle } from 'lucide-react';

export function WorkspaceSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div
      role="status"
      aria-label="Loading workspace"
      className="divide-border panel animate-fade-in divide-y overflow-hidden"
    >
      <span className="sr-only">Loading saved records…</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-4 p-4">
          <div className="skeleton size-10 shrink-0 rounded-[10px]" />
          <div className="flex-1 space-y-2">
            <div className="skeleton h-4 w-1/3 rounded-[6px]" />
            <div className="skeleton h-4 w-2/3 rounded-[6px]" />
          </div>
          <div className="skeleton hidden h-8 w-24 rounded-[8px] sm:block" />
        </div>
      ))}
    </div>
  );
}

export function WorkspaceEmpty({
  title,
  description,
  action,
  icon: Icon = Inbox,
}: {
  title: string;
  description: string;
  action?: ReactNode;
  icon?: typeof Inbox;
}) {
  return (
    <div className="border-border animate-fade-rise flex min-h-[18rem] flex-col items-center justify-center gap-3 rounded-[16px] border border-dashed p-8 text-center">
      <Icon aria-hidden="true" className="text-muted-foreground size-5 stroke-[1.5]" />
      <div className="max-w-md">
        <h2 className="text-foreground text-[15px] font-medium tracking-tight">{title}</h2>
        <p className="text-muted-foreground mt-2 text-[13px] leading-5">{description}</p>
      </div>
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function WorkspaceError({ message, children }: { message: string; children?: ReactNode }) {
  return (
    <div
      role="alert"
      className="border-destructive/30 bg-destructive/5 animate-fade-rise flex items-start gap-2.5 rounded-[14px] border p-4"
    >
      <AlertCircle
        aria-hidden="true"
        className="text-destructive mt-0.5 size-4 shrink-0 stroke-[1.5]"
      />
      <div className="min-w-0 flex-1">
        <p className="text-destructive text-[13px] font-medium">{message}</p>
        {children && <div className="mt-2.5">{children}</div>}
      </div>
    </div>
  );
}
