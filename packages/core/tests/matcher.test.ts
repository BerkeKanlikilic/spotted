import { describe, expect, it } from 'vitest';
import { deriveKeywords, gameMatcher, isGenericKeyword, matchesGame, normalize } from '../src/matcher.js';

const KEYWORDS = ['next station is', 'nextstationis', 'next station']; // Next Station is... (the example game)
const STRICT = ['next station is'];

describe('normalize', () => {
  it('maps Turkish letters before lowercasing (İ must not become i + combining dot)', () => {
    expect(normalize('NEXT STATİON IS')).toBe('next station is');
    expect(normalize('İstasyon ılık şğüöç ŞĞÜÖÇ')).toBe('istasyon ilik sguoc sguoc');
    expect(normalize('IĞDIR ÇİĞKÖFTE Şişli Gölcük Üsküdar')).toBe('igdir cigkofte sisli golcuk uskudar');
  });

  it('strips accents, punctuation and extra whitespace', () => {
    expect(normalize('  Café — Next   Station is...!  ')).toBe('cafe next station is');
    expect(normalize('#NextStationIs')).toBe('nextstationis');
    expect(normalize('next-station_is')).toBe('next station is');
    expect(normalize('Pokémon: Ñandú Øre Straße')).toBe('pokemon nandu øre straße');
  });

  it('keeps letters and digits from other scripts', () => {
    expect(normalize('Следующая станция 2')).toBe('следующая станция 2');
    expect(normalize('ソーセージ RTA')).toBe('ソーセーシ rta'); // NFKD splits the dakuten off
  });

  it('writes standalone Roman numerals I–X as digits, so both spellings meet', () => {
    expect(normalize('Schedule I')).toBe('schedule 1');
    expect(normalize('schedule 1')).toBe('schedule 1');
    expect(normalize('GTA V, Civilization VI, Part IV, Final Fantasy X, Doom II')).toBe(
      'gta 5 civilization 6 part 4 final fantasy 10 doom 2',
    );
    expect(normalize('Ⅳ Ⅸ')).toBe('4 9'); // Unicode Roman numeral characters
    expect(normalize('VII VIII IX III')).toBe('7 8 9 3');
  });

  it('leaves Roman letters inside words and numerals above X alone', () => {
    expect(normalize('Vixen Xi Civic Mix XI XX')).toBe('vixen xi civic mix xi xx');
    expect(normalize('v2 IIx')).toBe('v2 iix');
  });
});

describe('Roman numeral matching', () => {
  it.each([
    ['Schedule I', 'SCHEDULE 1 with the boys'],
    ['Schedule I', 'schedule i day 3'],
    ['Schedule 1', 'Schedule I empire'],
    ['Schedule I', '#ScheduleI'],
    ['Schedule I', '#Schedule1 grind'],
    ['Grand Theft Auto V', 'grand theft auto 5 rp'],
  ])('%j matches %j', (keyword, title) => {
    expect(matchesGame(title, [keyword])).toBe(true);
  });

  it('does not turn a different number into a match', () => {
    expect(matchesGame('Schedule 2 leaks', ['Schedule I'])).toBe(false);
    expect(matchesGame('schedule ii', ['Schedule I'])).toBe(false);
  });

  it("matches a name containing the pronoun I both ways (it is normalized like any title)", () => {
    expect(matchesGame("No, I'm not a human — part 2", ["No, I'm Not A Human"])).toBe(true);
    expect(matchesGame('#NoImNotAHuman', ["No, I'm Not A Human"])).toBe(true);
  });
});

describe('matchesGame', () => {
  it.each([
    'NEXT STATİON IS',
    'next-station-is',
    '#NextStationIs',
    'Next Station is... DEMO',
    'Playing NextStationIs today!',
    'yeni oyun: next station is | türkçe',
    'NEXT_STATION_IS demo first look',
  ])('matches %j', (title) => {
    expect(matchesGame(title, KEYWORDS)).toBe(true);
    expect(matchesGame(title, STRICT)).toBe(true);
  });

  it.each(['next stationary', 'Next Stage is here', 'station next is', 'Just Chatting', ''])(
    'does not match %j with the strict keyword',
    (title) => {
      expect(matchesGame(title, STRICT)).toBe(false);
    },
  );

  it('the short `next station` keyword is intentionally broader, but still whole words', () => {
    expect(matchesGame('Train sim — next station: Tokyo', ['next station'])).toBe(true);
    expect(matchesGame('#NextStation tonight', ['next station'])).toBe(true);
    expect(matchesGame('next stationary', ['next station'])).toBe(false);
    expect(matchesGame('next stage', ['next station'])).toBe(false);
  });

  it('ignores blank keywords', () => {
    expect(matchesGame('anything', ['', '  ', '...'])).toBe(false);
  });
});

describe('matchesGame word boundaries', () => {
  it('matches single-word names only as whole words', () => {
    expect(matchesGame('PEAK with friends!', ['Peak'])).toBe(true);
    expect(matchesGame("Peak'te zirveye çıkıyoruz", ['Peak'])).toBe(true);
    expect(matchesGame('speaking of games', ['Peak'])).toBe(false);
    expect(matchesGame('peaky blinders rp', ['Peak'])).toBe(false);
  });

  it('splits words where unspaced scripts (CJK, Thai) meet Latin, Cyrillic or digits', () => {
    expect(normalize('ラブ鯖SCUM！廃バンカー')).toBe('ラフ鯖 scum 廃ハンカー');
    expect(matchesGame('ラブ鯖SCUM！廃バンカー行くか!', ['SCUM'])).toBe(true);
    expect(matchesGame('玩NextStationIs第2天', ['next station is'])).toBe(true);
    expect(matchesGame('스케줄Schedule1하는중', ['Schedule I'])).toBe(true);
  });

  it('joins words only on word boundaries, never inside a longer word', () => {
    expect(matchesGame('NextStation is live', ['next station is'])).toBe(true);
    expect(matchesGame('next stationIs live', ['next station is'])).toBe(true);
    expect(matchesGame('#nextstationisgame', ['next station is'])).toBe(false);
    expect(matchesGame('#unnextstationis', ['next station is'])).toBe(false);
  });

  it('only joins words for multi-word keywords of 6+ letters', () => {
    expect(matchesGame('#NextStationIs day 2', ['next station is'])).toBe(true);
    expect(matchesGame('REPO with friends', ['r e p o'])).toBe(false); // 'repo' is too short to join
    expect(matchesGame('reporting live', ['R.E.P.O.', 'repo'])).toBe(false);
    expect(matchesGame('R.E.P.O. funny moments', ['R.E.P.O.'])).toBe(true);
  });

  it('ignores trademark signs on either side', () => {
    expect(matchesGame('Lethal Company™ run', ['Lethal Company'])).toBe(true);
    expect(matchesGame('lethal company run', ['Lethal Company™'])).toBe(true);
    expect(normalize('DREDGE®')).toBe('dredge');
  });

  it('gameMatcher agrees with matchesGame on pre-normalized titles', () => {
    const m = gameMatcher({ keywords: KEYWORDS });
    expect(m(normalize('Playing NextStationIs today!'))).toMatchObject({ source: 'title' });
    expect(m(normalize('Just Chatting'))).toBeNull();
  });
});

describe('aliases and reject words', () => {
  const sausage = gameMatcher({
    keywords: ['A Weird Game About Sausage'],
    aliases: ['sausage game', 'weird sausage game'],
    rejectWords: ['sausage party'],
  });
  const m = (title: string) => sausage(normalize(title));

  it('reports a name match as `title` and an alias-only match as `alias`', () => {
    expect(m('A Weird Game About Sausage first look')).toEqual({
      source: 'title',
      keyword: 'A Weird Game About Sausage',
      needsModeration: false,
    });
    expect(m('the SAUSAGE GAME is back')).toEqual({ source: 'alias', keyword: 'sausage game', needsModeration: false });
    expect(m('#SausageGame speedrun')).toMatchObject({ source: 'alias' }); // joined form, 11 letters
  });

  it('prefers the name when both a name keyword and an alias match', () => {
    expect(m('A Weird Game About Sausage (the sausage game)')).toMatchObject({ source: 'title' });
  });

  it('matches aliases on word boundaries only, never inside words', () => {
    expect(m('sausage gamer life')).toBeNull();
    expect(m('bratsausage game')).toBeNull(); // joined only from the keyword side
  });

  it('a reject word vetoes any match, and only as whole words', () => {
    expect(m('sausage game? more like a sausage party')).toBeNull();
    expect(m('sausage game at the sausage partyhouse')).toMatchObject({ source: 'alias' });
  });

  it('ignores blank aliases and reject words', () => {
    const rules = gameMatcher({ keywords: ['Dredge'], aliases: ['', '...'], rejectWords: [' ', '!!'] });
    expect(rules(normalize('dredge fishing'))).toMatchObject({ source: 'title' });
  });
});

describe('generic-name guard', () => {
  it.each(['Peak', 'MISERY', 'REMATCH', 'Schedule', 'Inside', 'TP', 'SoD', '2077'])('%j is generic', (k) => {
    expect(isGenericKeyword(k)).toBe(true);
  });

  it.each(['Invokyr', 'Timberborn', 'Mewgenics', 'Batomon', 'ootss', 'Peak game', 'Schedule I'])('%j is not', (k) => {
    expect(isGenericKeyword(k)).toBe(false);
  });

  it('marks a match on generic keywords only as needing moderation', () => {
    const peak = gameMatcher({ keywords: ['Peak'], aliases: ['peak climbing game'] });
    expect(peak(normalize('PEAK with friends'))).toEqual({ source: 'title', keyword: 'Peak', needsModeration: true });
    expect(peak(normalize('peak climbing game day 2'))).toMatchObject({ source: 'title', needsModeration: false });
  });
});

describe('deriveKeywords', () => {
  it.each([
    ['Next Station is...', ['Next Station is...']],
    ['Lethal Company™', ['Lethal Company']],
    ['Escape the Backrooms Demo', ['Escape the Backrooms']],
    ["Five Nights at Freddy's: Secret of the Mimic", ["Five Nights at Freddy's: Secret of the Mimic", "Five Nights at Freddy's"]],
    ['DOOM: The Dark Ages', ['DOOM: The Dark Ages']], // 'DOOM' alone is too generic
    ['R.E.P.O.', ['R.E.P.O.', 'repo']],
    ['V.I.P.', ['V.I.P.', 'vip']], // letters, not Roman numerals
  ])('%j → %j', (name, expected) => {
    expect(deriveKeywords(name)).toEqual(expected);
  });
});
