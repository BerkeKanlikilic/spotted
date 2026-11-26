import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { LegalPage } from '@/components/legal-page';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('Home'))('terms') };
}

export default async function TermsPage() {
  const t = await getTranslations('Legal');
  return (
    <LegalPage title={t('termsTitle')}>
      <p>These terms apply to this instance of Spotted, run by [operator name and address]. By signing in you accept them. Contact: [contact email].</p>

      <h2>The service</h2>
      <p>Spotted looks for streams, videos and clips of your game on public platforms and posts them to your Discord server. It finds much of this coverage, not all of it: games without a platform category rely on creators naming the game in their titles. Results can include things that aren’t your game, which is why you moderate them.</p>

      <h2>Your account</h2>
      <p>You sign in with Discord and need to follow Discord’s terms. Very new Discord accounts can’t add a game. The free plan covers one game per account and per Discord server, with limits on keywords and aliases. Use it for a game you made or represent.</p>

      <h2>Fair use</h2>
      <p>Don’t use Spotted to track games beyond your plan, overload the service, get around its limits, harass creators, or post anything unlawful. We may limit or close accounts that do.</p>

      <h2>Third-party platforms</h2>
      <p>Spotted depends on Discord, Twitch, Kick, YouTube and Steam. If they change or limit their services, parts of Spotted may stop working. Use of YouTube data is also subject to the <a href="https://www.youtube.com/t/terms">YouTube Terms of Service</a>. Creators own their content; Spotted links to it and shows limited details about it.</p>

      <h2>Availability and price</h2>
      <p>Spotted is free for now. We may add paid plans, and will tell you before anything you use starts to cost money. We may change or end the service, and aim to give notice when we can.</p>

      <h2>No warranty</h2>
      <p>Spotted is provided as it is, without guarantees that it will find every piece of coverage or always be available. To the extent the law allows, the operator isn’t liable for indirect losses from using it.</p>

      <h2>Ending your use</h2>
      <p>You can stop at any time and ask us to delete your data. See the <a href="/privacy">privacy policy</a>.</p>

      <h2>Changes and law</h2>
      <p>We may update these terms and will say so in the product if the change is significant. [Governing law to be added.]</p>
    </LegalPage>
  );
}
