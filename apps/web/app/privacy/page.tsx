import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LegalPage } from '@/components/legal-page';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('Home'))('privacy') };
}

export default async function PrivacyPage() {
  const t = await getTranslations('Legal');
  return (
    <LegalPage title={t('privacyTitle')}>
      <p>This instance of Spotted is run by [operator name and address]. This page explains what it stores and why. Questions and requests: [contact email].</p>

      <h2>What we store about you</h2>
      <ul>
        <li>From Discord when you sign in: your Discord ID, username, display name and avatar. We work out when your account was created from its ID. We don’t ask for your email address.</li>
        <li>The Discord sign-in tokens, encrypted. They let us list the servers you’re in so you can pick one. We don’t keep that list.</li>
        <li>What you set up: your game, keywords, aliases, reject words, moderation rules, blocked channels, your Discord server’s name and ID, and the channels you pick.</li>
        <li>What you do: moderation decisions, with who made them.</li>
        <li>A session cookie to keep you signed in, and cookies remembering your language and open workspace. We use no advertising or analytics cookies.</li>
        <li>Your email address, only if you join the waitlist. We use it only to tell you Spotted is open.</li>
      </ul>

      <h2>What we store about creators</h2>
      <p>To find coverage, we read public information from Twitch, Kick and YouTube: channel names and IDs, stream, video and clip titles, viewer and view counts, thumbnails, languages and links. We keep this as a record of the coverage we found. If you are a creator and want your data removed, contact us.</p>

      <h2>Why we use it</h2>
      <p>To run the service you asked for: finding coverage of your game, posting it to your Discord, and showing it on your dashboard. We also use public stream data in aggregate to measure how well title matching works. We don’t sell personal data.</p>

      <h2>Who processes it</h2>
      <ul>
        <li>Railway hosts the service and database in the United States.</li>
        <li>Discord receives the messages we post to your server, and handles sign-in.</li>
        <li>Twitch, Kick, YouTube, IGDB and Steam answer our lookups about games and public content. We don’t send them your personal data.</li>
      </ul>

      <h2>YouTube</h2>
      <p>Spotted uses YouTube API Services. By using Spotted you agree to the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>. Google’s handling of data is described in the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>. We store YouTube API data for at most 30 days without refreshing it, and remove data for videos that are gone. You can review access by third parties at <a href="https://security.google.com/settings/security/permissions">Google’s security settings</a>, though Spotted doesn’t access your Google account.</p>

      <h2>How long we keep it</h2>
      <p>Account and workspace data stays until you ask us to delete it. Waitlist emails are deleted once we’ve contacted you or when you ask.</p>

      <h2>Your rights</h2>
      <p>You can ask for a copy of your data, or ask us to correct or delete it, by contacting us. Depending on where you live, you may have further rights under laws such as the GDPR or Turkey’s KVKK, including complaining to your data protection authority.</p>

      <h2>Changes</h2>
      <p>We’ll update this page when this changes, and tell you in the product if the change is significant.</p>
    </LegalPage>
  );
}
