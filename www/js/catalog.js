var Catalog = (function () {
  const SLOTS = ['frame', 'plate', 'back', 'felt', 'emote'];
  // a worn slot, as opposed to emote packs that work as soon as they are owned
  const WORN = ['frame', 'plate', 'back', 'felt'];
  const PACKS = [80, 500, 1200, 2500, 6500, 14000, 30000];
  // the dollar prices of the packs, for the bonus shown when the store gives none
  const USD = { 80: 0.99, 500: 4.99, 1200: 9.99, 2500: 19.99, 6500: 49.99, 14000: 99.99, 30000: 199.99 };
  const PREFIX = 'com.aytutuna.amerikano.tokens.';
  // chip packs, sold to adults for money: chips are for playing, tokens only for looks
  const CHIPS = [8000, 50000, 120000, 250000, 650000, 1400000, 3000000];
  const CHIPS_USD = { 8000: 0.99, 50000: 4.99, 120000: 9.99, 250000: 19.99, 650000: 49.99, 1400000: 99.99, 3000000: 199.99 };
  const CHIPS_PREFIX = 'com.aytutuna.amerikano.chips.';
  const PASS = 'com.aytutuna.amerikano.pass';
  const VIP = 'com.aytutuna.amerikano.vip.monthly';
  const VIP_TOKENS = 500;
  const DAILY = 20;
  const MATCH = 2;
  // the games in a public or tournament match; the engine's own count follows this
  const MATCH_GAMES = 4;
  // what a match is worth in xp for the pace of the computer players: about 14.25 a game
  const matchXp = (games = MATCH_GAMES) => Math.round(games * 14.25);

  // vip: true keeps an item for subscribers: free while the subscription runs, never sold
  const ITEMS = [
    { id: 'frame-brass', slot: 'frame', price: 250 },
    { id: 'frame-laurel', slot: 'frame', price: 400 },
    { id: 'frame-kilim', slot: 'frame', price: 500 },
    { id: 'frame-moon', slot: 'frame', price: 600 },
    { id: 'frame-ember', slot: 'frame', price: 750 },
    { id: 'frame-royal', slot: 'frame', price: 1000 },
    { id: 'plate-oak', slot: 'plate', price: 250 },
    { id: 'plate-copper', slot: 'plate', price: 400 },
    { id: 'plate-kilim', slot: 'plate', price: 500 },
    { id: 'plate-night', slot: 'plate', price: 700 },
    { id: 'plate-gilt', slot: 'plate', price: 900 },
    { id: 'back-lattice', slot: 'back', price: 300 },
    { id: 'back-emerald', slot: 'back', price: 400 },
    { id: 'back-amber', slot: 'back', price: 500 },
    { id: 'back-star', slot: 'back', price: 700 },
    { id: 'back-sultan', slot: 'back', price: 900 },
    { id: 'felt-plum', slot: 'felt', price: 300 },
    { id: 'felt-ink', slot: 'felt', price: 400 },
    { id: 'felt-copper', slot: 'felt', price: 500 },
    { id: 'felt-teal', slot: 'felt', price: 600 },
    { id: 'felt-kilim', slot: 'felt', price: 800 },
    { id: 'frame-gold', slot: 'frame', vip: true },
    { id: 'plate-vip', slot: 'plate', vip: true },
    { id: 'back-vip', slot: 'back', vip: true },
    { id: 'emo-cafe', slot: 'emote', price: 400, emotes: ['tea', 'cezve', 'baklava', 'lamp'] },
    { id: 'emo-luck', slot: 'emote', price: 500, emotes: ['eye', 'clover', 'shoe', 'dice'] },
    { id: 'emo-cheek', slot: 'emote', price: 600, emotes: ['shades', 'flame', 'zzz', 'clap'] },
    // the season pass's own items: never sold, only claimed. pass is the season they came with, 1 for the stickers every season gives
    { id: 'back-s1', slot: 'back', pass: 202612 },
    { id: 'frame-s1', slot: 'frame', pass: 202612 },
    { id: 'felt-s1', slot: 'felt', pass: 202612 },
    { id: 'emo-s1', slot: 'emote', pass: 202612, emotes: ['st7', 'st8', 'st9', 'st10'] },
    { id: 'plate-s1', slot: 'plate', pass: 202612 },
    { id: 'gift-s1', slot: 'gift', pass: 202612 },
    { id: 'back-s2', slot: 'back', pass: 202701 },
    { id: 'frame-s2', slot: 'frame', pass: 202701 },
    { id: 'felt-s2', slot: 'felt', pass: 202701 },
    { id: 'emo-s2', slot: 'emote', pass: 202701, emotes: ['st11', 'st12', 'st13', 'st14'] },
    { id: 'plate-s2', slot: 'plate', pass: 202701 },
    { id: 'gift-s2', slot: 'gift', pass: 202701 },
    ...[1, 2, 3, 4, 5, 6].map(n => ({ id: 'stk-' + n, slot: 'emote', pass: 1, emotes: ['st' + n] })),
    // the reward for three paid invites: never sold, shown once owned
    { id: 'frame-ref', slot: 'frame', pass: 1 },
    // the month's limited items, sold for tokens until the month ends
    { id: 'frame-m1', slot: 'frame', price: 500, month: '2026-12' },
    { id: 'back-m1', slot: 'back', price: 750, month: '2026-12' },
    { id: 'frame-m2', slot: 'frame', price: 500, month: '2027-01' },
    { id: 'back-m2', slot: 'back', price: 750, month: '2027-01' }
  ];

  // what is on sale in each UTC month; an item with a month is in the shop in that month only
  const MONTHLY = { '2026-12': ['frame-m1', 'back-m1'], '2027-01': ['frame-m2', 'back-m2'] };
  const monthOf = t => {
    const d = new Date(t);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
  };
  const monthly = (now = Date.now()) => MONTHLY[monthOf(now)] || [];
  const onSale = (id, now = Date.now()) => monthly(now).includes(id);
  // the first moment after the month that holds t
  const monthEnd = t => {
    const d = new Date(t);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  };

  // The season pass: 30 tiers of 550 xp. A tier gives some of chips, tokens and one thing to keep: item names a role in the month's
  // set (PASS_SEASON) or an item of its own, title a title. A cell not listed gives nothing. The premium track never gives chips.
  const PASS_XP = 550;
  const PASS_TIERS = {
    free: {
      3: { chips: 300 }, 5: { chips: 400 }, 7: { chips: 450 }, 9: { chips: 500 }, 10: { tokens: 10 }, 11: { chips: 550 }, 13: { chips: 600 }, 15: { chips: 650 }, 17: { chips: 700 },
      19: { chips: 750 }, 20: { tokens: 10 }, 21: { chips: 800 }, 23: { chips: 900 }, 25: { chips: 1400, item: 'stk-1' }, 30: { tokens: 10 }
    },
    prem: {
      3: { item: 'stk-2' }, 4: { item: 'back' }, 6: { tokens: 20 }, 8: { item: 'frame' }, 9: { item: 'stk-3' }, 10: { title: 'title-1' }, 12: { tokens: 20 }, 13: { item: 'felt' },
      15: { item: 'stk-4' }, 18: { tokens: 20, item: 'pack' }, 20: { title: 'title-2' }, 21: { item: 'stk-5' }, 23: { item: 'plate' }, 24: { tokens: 20 }, 27: { item: 'stk-6' },
      28: { item: 'gift' }, 30: { tokens: 20, title: 'title-3' }
    }
  };
  const PASS_SEASON = {
    202612: { back: 'back-s1', frame: 'frame-s1', felt: 'felt-s1', pack: 'emo-s1', plate: 'plate-s1', gift: 'gift-s1' },
    202701: { back: 'back-s2', frame: 'frame-s2', felt: 'felt-s2', pack: 'emo-s2', plate: 'plate-s2', gift: 'gift-s2' }
  };
  const TITLES = ['title-1', 'title-2', 'title-3'];
  // the month's items, or the last month's that has a set
  const passSet = season => {
    const keys = Object.keys(PASS_SEASON).map(Number).sort((a, b) => a - b);
    const k = keys.filter(x => x <= season).pop() || keys[keys.length - 1];
    return PASS_SEASON[k];
  };
  const passItem = (season, what) => passSet(season)[what] || what;

  const byId = Object.fromEntries(ITEMS.map(i => [i.id, i]));
  const pack = key => ITEMS.find(i => i.emotes && i.emotes.includes(key));

  const product = n => PREFIX + n;
  // the token amount of a product id, 0 for anything that is not a pack
  const amount = id => {
    const n = typeof id === 'string' && id.startsWith(PREFIX) ? Number(id.slice(PREFIX.length)) : 0;
    return PACKS.includes(n) ? n : 0;
  };

  // what the final of a tournament shares out, first place down: 90 % of the eight buy-ins as half, a quarter, 15 % and 10 %.
  // Places 5 to 8 win nothing. The cup screen and the payout both read it.
  const prizes = buy => [50, 25, 15, 10].map(x => Math.round(72 * buy * x / 1000));

  const chipProduct = n => CHIPS_PREFIX + n;
  // the chip amount of a product id, 0 for anything that is not a chip pack
  const chipsOf = id => {
    const n = typeof id === 'string' && id.startsWith(CHIPS_PREFIX) ? Number(id.slice(CHIPS_PREFIX.length)) : 0;
    return CHIPS.includes(n) ? n : 0;
  };

  return { SLOTS: SLOTS, WORN: WORN, ITEMS: ITEMS, PASS_XP: PASS_XP, PASS_TIERS: PASS_TIERS, TITLES: TITLES, passItem: passItem, MONTHLY: MONTHLY, monthOf: monthOf, monthly: monthly, onSale: onSale, monthEnd: monthEnd, PACKS: PACKS, CHIPS: CHIPS, CHIPS_USD: CHIPS_USD, PASS: PASS, prizes: prizes, VIP: VIP, VIP_TOKENS: VIP_TOKENS, USD: USD, DAILY: DAILY, MATCH: MATCH, MATCH_GAMES: MATCH_GAMES, matchXp: matchXp, item: id => byId[id], pack: pack, product: product, amount: amount, chipProduct: chipProduct, chipsOf: chipsOf };
})();

if (typeof module !== 'undefined') module.exports = Catalog;
