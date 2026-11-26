import { Radar } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { LocaleSwitcher } from '@/components/locale-switcher';
import { NavLinks } from '@/components/nav-links';
import { SignOutButton } from '@/components/sign-out-button';
import { requireWorkspace } from '@/lib/session';

export const dynamic = 'force-dynamic';

/** The signed-in app: everything under it has a session and an open workspace. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const { user, workspace, scope } = await requireWorkspace();
  const pending = await scope.countPending();
  const t = await getTranslations('App');
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-10 border-b bg-background/80 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-3 px-4">
          <Link href="/dashboard" className="flex items-center gap-2 font-semibold">
            <Radar className="size-5 text-primary" />
            <span className="hidden sm:inline">Spotted</span>
          </Link>
          <span className="truncate text-sm text-muted-foreground" title={t('workspace')}>
            / {workspace.name}
          </span>
          <div className="ml-auto flex items-center gap-2">
            {user.image ? (
              // eslint-disable-next-line @next/next/no-img-element -- Discord CDN avatar, tiny
              <img src={user.image} alt="" className="size-7 rounded-full" />
            ) : null}
            <span className="hidden max-w-40 truncate text-sm md:inline">{user.name}</span>
            <LocaleSwitcher />
            <SignOutButton />
          </div>
        </div>
        <div className="mx-auto max-w-5xl px-2">
          <NavLinks pending={pending} />
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">{children}</main>
    </div>
  );
}
