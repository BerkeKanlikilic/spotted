import { describe, expect, it } from 'vitest';
import { botLanguage, clickNotice, coverageEmbed, moderatedMessage, moderationMessage, shareMessage, testItemTitle } from '../src/discord/messages.js';

const item = (language?: string) => ({
  id: 'i1',
  platform: 'twitch',
  type: 'stream' as const,
  url: 'https://twitch.tv/ayla',
  title: 'first look',
  creatorName: 'ayla_plays',
  thumbnailUrl: null,
  viewers: 1234,
  peakViewers: 1500,
  language: null,
  categoryName: null,
  publishedAt: new Date('2026-10-30T10:00:00Z'),
  matchSource: 'title' as const,
  matchedKeyword: 'next station',
  needsModeration: true,
  status: 'pending' as const,
  moderatedBy: null,
  shareChannelId: null,
  discoveredAt: new Date('2026-10-30T10:01:00Z'),
  ...(language && { workspace: { language } }),
});

describe('Discord messages by workspace language', () => {
  it('stays English without a workspace, or with a language we lack', () => {
    for (const fixture of [item(), item('en'), item('de')]) {
      const message = moderationMessage(fixture, 'Next Station');
      expect(message.content).toBe('🆕 Possible stream of **Next Station** by **aylaplays** — title names the game (“next station”) ⚠️ generic name — check carefully');
      expect(message.components[0]?.components.map((b) => b.label)).toEqual(['Approve & Share', 'Approve Silently', 'Reject', 'Block']);
    }
    expect(botLanguage(undefined)).toBe('en');
    expect(botLanguage('tr')).toBe('tr');
  });

  it('writes the queue message in Turkish, with names labelled instead of inflected', () => {
    const message = moderationMessage(item('tr'), 'Next Station');
    expect(message.content).toBe('🆕 Olası yayın • Oyun: **Next Station** • Kanal: **aylaplays** — başlıkta oyunun adı geçiyor (“next station”) ⚠️ yaygın bir ad, dikkatlice kontrol et');
    expect(message.components[0]?.components.map((b) => b.label)).toEqual(['Onayla ve Paylaş', 'Sessizce Onayla', 'Reddet', 'Engelle']);
    expect(message.components[0]?.components[0]?.custom_id).toBe(moderationMessage(item('en'), 'x').components[0]?.components[0]?.custom_id);
  });

  it('writes embed fields and numbers in Turkish', () => {
    const embed = coverageEmbed({ ...item('tr'), title: ' ' }, 'Game', { withMatch: true });
    expect(embed.title).toBe('(başlıksız yayın)');
    expect(embed.fields.map((f) => f.name)).toEqual(['Platform', 'İzleyici', 'Dil', 'Eşleşme']);
    expect(embed.fields[1]?.value).toBe('1.500');
    expect(embed.fields[2]?.value).toBe('bilinmiyor');
    const video = coverageEmbed({ ...item('tr'), type: 'video', viewers: null }, 'Game', { withMatch: false });
    expect(video.fields[1]).toEqual({ name: 'Görüntülenme', value: 'bilinmiyor', inline: true });
  });

  it('writes every result line in Turkish', () => {
    const result = (status: 'approved_shared' | 'approved_silent' | 'rejected' | 'blocked', moderatedBy: string, shareChannelId: string | null = null) =>
      moderatedMessage({ ...item('tr'), status, moderatedBy, shareChannelId }, 'Game').content;
    expect(result('approved_shared', 'discord:42', '99')).toBe('👍 Onaylandı ve paylaşıldı (<@42>) → <#99>');
    expect(result('approved_silent', 'discord:42')).toBe('🤫 Sessizce onaylandı (<@42>)');
    expect(result('rejected', 'auto')).toBe('👎 Reddedildi (otomatik)');
    expect(result('blocked', 'rule:r1')).toBe('⛔ Engellendi (engelleme kuralı) — bu kanal bir daha görünmeyecek: aylaplays');
  });

  it('writes the public share lines in Turkish', () => {
    expect(shareMessage(item('tr'), 'Game').content).toBe('🔴 **aylaplays** yayında! Oyun: **Game**');
    expect(shareMessage({ ...item('tr'), type: 'video' }, 'Game').content).toBe('▶️ **aylaplays** yeni bir video yayınladı. Oyun: **Game**');
    expect(shareMessage({ ...item('tr'), type: 'clip' }, 'Game').content).toBe('🎬 Yeni klip! Oyun: **Game** • Kanal: **aylaplays**');
  });

  it('localizes click replies and the sample title', () => {
    expect(clickNotice('gone')).toBe('This coverage item no longer exists.');
    expect(clickNotice('wrongChannel', { workspace: { language: 'tr' } })).toBe('Bu içerik yalnızca oyunun moderasyon kanalından yönetilir.');
    expect(testItemTitle('tr', 'Game')).toBe('[TEST] Oyun: Game — Spotted’dan bir örnek');
  });
});
