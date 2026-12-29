// The home page's account band (owner request 2026-11-17, docs/adr/0039-member-navigation.md; the
// redesign of 2026-12-29, ADR 0107): a visitor is asked to take their place in the line; a signed-in
// member gets the way back to their dashboard instead of a sign-up button. The home page stays
// prerendered: this part reads the session per request and streams in behind <Suspense>, with the
// visitor's band as its fallback. It shows nothing private beyond "you are signed in".

import Link from 'next/link';
import type { ReactNode } from 'react';

import { ArrowRightIcon } from '@/components/icons';
import { buttonVariants } from '@/components/ui/button-variants';
import { getRequestPrincipal } from '@/server/auth/web';

function Band({ signedIn, title, text, children }: { signedIn: boolean; title: string; text: string; children: ReactNode }) {
  return (
    <section
      aria-labelledby="account-heading"
      data-testid="home-account"
      data-signed-in={signedIn}
      className="mb-section flex flex-wrap items-center justify-between gap-x-10 gap-y-5 rounded-sm border border-border-subtle bg-surface-1 p-5 md:mb-section-desktop md:p-7"
    >
      <div className="grid flex-1 basis-72 gap-2">
        <h2 id="account-heading" className="font-display text-section">
          {title}
        </h2>
        <p className="max-w-[52ch] text-base text-fg-muted">{text}</p>
      </div>
      <div className="flex flex-wrap gap-3">{children}</div>
    </section>
  );
}

export function VisitorAccountLine() {
  return (
    <Band signedIn={false} title="Your place in the line" text="Name your teacher and they confirm it. With a public profile and a photo you can be picked for this page too. It is free.">
      <Link href="/sign-up" className={buttonVariants({ variant: 'primary' })}>
        Create an account
      </Link>
      <Link href="/sign-in" className={buttonVariants({ variant: 'secondary' })}>
        Sign in
      </Link>
    </Band>
  );
}

export async function HomeAccountLine() {
  const principal = await getRequestPrincipal();
  if (!principal) return <VisitorAccountLine />;
  return (
    <Band signedIn title="Your place in the line" text="You are signed in. Your teachers, requests and next steps are on your dashboard.">
      <Link href="/dashboard" className={buttonVariants({ variant: 'primary' })}>
        Open your dashboard
        <ArrowRightIcon />
      </Link>
    </Band>
  );
}
