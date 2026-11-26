'use client';
import { LogIn } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { cn } from '@/lib/utils';

export function SignInButton({ label, className }: { label?: string; className?: string }) {
  const t = useTranslations('SignIn');
  const [pending, setPending] = useState(false);
  return (
    <Button
      variant="discord"
      size="lg"
      className={cn('w-full', className)}
      disabled={pending}
      onClick={async () => {
        setPending(true);
        const { error } = await authClient.signIn.social({ provider: 'discord', callbackURL: '/dashboard', errorCallbackURL: '/?error=sign-in' });
        if (error) setPending(false);
      }}
    >
      <LogIn />
      {pending ? t('opening') : (label ?? t('button'))}
    </Button>
  );
}
