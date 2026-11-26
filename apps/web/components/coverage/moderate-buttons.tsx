'use client';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import type { ModerationAction } from '@spotted/core/coverage';
import { moderateItem } from '@/app/(app)/coverage/actions';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

const BUTTONS: { action: ModerationAction; variant: 'default' | 'secondary' | 'outline' | 'destructive' }[] = [
  { action: 'share', variant: 'default' },
  { action: 'silent', variant: 'secondary' },
  { action: 'reject', variant: 'outline' },
  { action: 'block', variant: 'destructive' },
];

/** The same four actions as the Discord buttons. */
export function ModerateButtons({ itemId, creator }: { itemId: string; creator: string }) {
  const t = useTranslations('ModerateButtons');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const act = (action: ModerationAction) =>
    start(async () => {
      setError(null);
      if (action === 'block' && !window.confirm(t('blockConfirm', { creator }))) return;
      const result = await moderateItem(itemId, action);
      if (!result.ok) setError(result.error);
    });
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {BUTTONS.map((b) => (
          <Button key={b.action} size="sm" variant={b.variant} disabled={pending} onClick={() => act(b.action)}>
            {t(b.action)}
          </Button>
        ))}
      </div>
      {error && <Alert variant="error">{error}</Alert>}
    </div>
  );
}
