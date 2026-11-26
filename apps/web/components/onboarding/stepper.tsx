import { Check } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { OnboardingStep } from '@spotted/core/onboarding';
import { cn } from '@/lib/utils';

const STEPS: Exclude<OnboardingStep, 'done'>[] = ['game', 'readiness', 'discord', 'channels', 'test'];

/** Steps before the current one are done; done steps can be reopened. */
export function Stepper({ current, shown }: { current: OnboardingStep; shown: OnboardingStep }) {
  const t = useTranslations('Stepper');
  const currentIndex = current === 'done' ? STEPS.length : STEPS.indexOf(current);
  return (
    <ol className="flex gap-1 overflow-x-auto pb-1 text-xs [scrollbar-width:none] sm:text-sm">
      {STEPS.map((s, i) => {
        const done = i < currentIndex;
        const active = s === shown;
        const body = (
          <span
            className={cn(
              'flex items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5',
              active ? 'bg-primary/15 text-primary' : done ? 'text-foreground hover:bg-muted' : 'text-muted-foreground',
            )}
          >
            <span className={cn('flex size-5 items-center justify-center rounded-full border text-[11px]', done && 'border-success bg-success/15 text-success')}>
              {done ? <Check className="size-3" /> : i + 1}
            </span>
            {t(s)}
          </span>
        );
        return <li key={s}>{done || active ? <Link href={`/onboarding?step=${s}`}>{body}</Link> : body}</li>;
      })}
    </ol>
  );
}
