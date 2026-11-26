import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

const STYLES = {
  info: { icon: Info, className: 'border-primary/30 bg-primary/10 text-foreground' },
  success: { icon: CheckCircle2, className: 'border-success/30 bg-success/10 text-foreground' },
  warning: { icon: AlertTriangle, className: 'border-warning/30 bg-warning/10 text-foreground' },
  error: { icon: XCircle, className: 'border-destructive/30 bg-destructive/10 text-foreground' },
} as const;

export function Alert({ variant = 'info', children, className }: { variant?: keyof typeof STYLES; children: ReactNode; className?: string }) {
  const { icon: Icon, className: tone } = STYLES[variant];
  return (
    <div role={variant === 'error' ? 'alert' : 'status'} className={cn('flex gap-2 rounded-md border px-3 py-2 text-sm', tone, className)}>
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1 [&_a]:underline">{children}</div>
    </div>
  );
}
