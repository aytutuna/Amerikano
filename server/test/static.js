// Checks that read files only: no microphone in the shipped builds, no unused text, no wrong lines.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '../..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const bad = [];
const fail = m => bad.push(m);

// voice is off in the shipped builds
if (/NSMicrophoneUsageDescription/.test(read('ios/App/App/Info.plist'))) fail('Info.plist asks for the microphone');
if (/RECORD_AUDIO|MODIFY_AUDIO_SETTINGS|hardware\.microphone/.test(read('android/app/src/main/AndroidManifest.xml'))) fail('the Android manifest asks for the microphone');
if (fs.existsSync(path.join(root, 'ios/App/App/AudioRoute.swift'))) fail('AudioRoute.swift is back in the iOS target');
if (/AudioRoute/.test(read('ios/App/App.xcodeproj/project.pbxproj'))) fail('the Xcode project still names AudioRoute');
if (!/var BUILD_VOICE = false;/.test(read('www/js/voice.js'))) fail('BUILD_VOICE is not false in voice.js');

// one bridge controller: the storyboard names it, the scene delegate makes none, and the plugin is registered on it once
if (!/customClass="ViewController" customModule="App"/.test(read('ios/App/App/Base.lproj/Main.storyboard'))) fail('Main.storyboard does not use ViewController');
if (/ViewController\(\)/.test(read('ios/App/App/SceneDelegate.swift'))) fail('SceneDelegate makes its own controller');
if ((read('ios/App/App/ViewController.swift').match(/registerPluginInstance\(GoogleSignInPlugin\(\)\)/g) || []).length !== 1) fail('GoogleSignInPlugin is not registered exactly once');

// text that nothing reads
const cx = vm.createContext({ document: {}, navigator: {}, Names: require('../../www/js/names.js') });
vm.runInContext(read('www/js/i18n.js'), cx, { filename: 'i18n.js' });
const S = vm.runInContext('I18n.S', cx);
const flat = (o, pre, out) => {
  for (const k of Object.keys(o)) {
    if (typeof o[k] !== 'object' || Array.isArray(o[k])) out.push(pre + k);
    else flat(o[k], pre + k + '.', out);
  }
  return out;
};
const keys = flat(S.en, '', []);
let src = read('www/index.html') + read('server/src/push.js');
for (const f of fs.readdirSync(path.join(root, 'www/js'))) if (f.endsWith('.js') && f !== 'i18n.js') src += read('www/js/' + f);
// a key built from a prefix at run time is used, and so are the ones picked by a ternary
const dynamic = ['joker', 'chat.emo.'];
const unused = keys.filter(k => {
  if (dynamic.some(d => k === d || k.startsWith(d))) return false;
  if (src.includes("'" + k + "'") || src.includes('"' + k + '"') || src.includes('`' + k + '`')) return false;
  const parts = k.split('.');
  for (let i = 1; i <= parts.length; i++) {
    const pre = parts.slice(0, i).join('.') + '.';
    if (src.includes("'" + pre + "' +") || src.includes('`' + pre + '${')) return false;
  }
  return true;
});
for (const k of unused) fail('text nothing reads: ' + k);
// the twelve that were removed, which a dynamic prefix would hide
for (const k of ['cards', 'playing', 'stockEmpty', 'st.sel', 'start.fan', 'setup.title', 'setup.nPlayers', 'net.create', 'net.hostTag', 'hall.need', 'end.title', 'fr.invTitle']) {
  if (keys.includes(k)) fail('removed text is back: ' + k);
}

// lines that were wrong and must not come back, in English and Turkish
const get = (tbl, k) => k.split('.').reduce((o, x) => (o ? o[x] : undefined), tbl);
const wrong = [
  ['en', /each chip on the table|Opponent speed|lowest total wins the pot/i],
  ['tr', /masadaki her çip|toplamı en düşük olan kasayı alır|Rakip hızı/i]
];
for (const [code, re] of wrong) {
  for (const k of flat(S[code], '', [])) {
    const v = get(S[code], k);
    if (typeof v === 'string' && re.test(v)) fail('wrong line in ' + code + ': ' + k);
  }
}
// chips are sold as chip packs now: the three lines that used to say they never are must name the packs instead
for (const [code, never, packs] of [['en', /never (be )?(bought|sold)|can never be bought|are never sold/i, /chip packs?/i], ['tr', /asla (alınıp )?satılamaz|asla satılmaz|hiçbir zaman satılmaz/i, /çip paket/i]]) {
  for (const k of ['warn.text', 'warn.note', 'shop.rule']) {
    const v = get(S[code], k);
    if (never.test(v)) fail(k + ' in ' + code + ' still says chips are never sold');
    if (!packs.test(v)) fail(k + ' in ' + code + ' does not name chip packs');
  }
}
// one chip and one token read in the singular
const one = { 'end.change': { n: 1, abs: '1' }, 'end.tokens': { n: 1 }, 'end.bonus': { n: 1 }, 'hall.stakeAt': { n: 1 }, 'pf.got': { n: 1 }, 'gift.cost': { n: 1 }, 'fr.invText': { name: 'A', n: 1 }, 'end.unit': { stake: 10, unit: '1', n: 1 } };
for (const [k, v] of Object.entries(one)) {
  const s = get(S.en, k)(v);
  if (/1 (chips|tokens)/.test(s)) fail('plural of one in ' + k + ': ' + s);
}
if (!/penalty card/.test(S.en.claimBody({ left: 2 }))) fail('claimBody does not name the cost');

// the terms and the privacy page: English and Turkish in one file, the other sixteen languages in www/legal
const OTHERS = ['es', 'pt', 'fr', 'it', 'nl', 'de', 'pl', 'ru', 'uk', 'ar', 'hi', 'id', 'ja', 'ko', 'zh-Hans', 'zh-Hant'];
const shape = h => ['<h2>', '<h3>', '<li>', '<p>'].map(t => h.split(t).length - 1).join('/');
const part = (h, id) => {
  const i = h.indexOf('<section id="' + id + '"');
  return i < 0 ? '' : h.slice(i, h.indexOf('</section>', i));
};
const WORDS = {
  privacy: {
    en: ['date of birth', 'Google', '2,500', 'hash', 'Resend', 'RevenueCat', 'Cloudflare', 'AdMob', '12 months', '30 days', '35 days', '90 days', 'computer players', 'player number', 'trade-word', 'the country your internet address belongs to', 'South Korea', 'Declared Age Range', 'the refund count', 'the state your internet address belongs to', 'for one year', 'league group', '13 months'],
    tr: ['doğum tarihi', 'Google', '2.500', 'hash', 'Resend', 'RevenueCat', 'Cloudflare', 'AdMob', '12 ay', '30 gün', '35 gün', '90 gün', 'bilgisayar oyuncuları', 'oyuncu numarası', 'çip alım satımı', '6698', '11. maddesi', 'Güney Kore', 'Declared Age Range', 'iade sayısı', 'internet adresinin ait olduğu eyalet', 'bir yıl', 'Lig grubundaki', '13 ay']
  },
  terms: {
    en: ['computer players', 'no cash value', 'Ontario', 'refund', 'South Korea', 'Turkey', 'Chip packs are the one exception', 'Washington State or Kentucky', '72 hours', '/legal/sales.html', 'cannot be bought', 'does not renew by itself'],
    tr: ['bilgisayar oyuncuları', 'Nakit değerleri yoktur', 'Tüketici Hakem Heyeti', '6502', 'Tüketici Mahkemesi', 'Güney Kore', 'Çip paketleri', 'Washington Eyaleti', '72 saat', '/legal/sales-tr.html', 'satın alınamaz', 'kendiliğinden yenilenmez']
  }
};
// a restored identity record stays up to a year, linked to the account it came back to
const LINKED = {
  en: 'linked to the account it came back to',
  tr: 'geri döndüğü hesaba bağlı',
  es: 'vinculado a la cuenta a la que volvió',
  pt: 'vinculado à conta para a qual voltou',
  fr: 'lié au compte auquel il est revenu',
  it: 'collegato all’account a cui è tornato',
  nl: 'gekoppeld aan het account waarop het is teruggekomen',
  de: 'verknüpft mit dem Konto, auf das er zurückgekehrt ist',
  pl: 'powiązany z kontem, do którego wrócił',
  ru: 'связана с учётной записью, к которой вернулась',
  uk: 'пов’язаний з обліковим записом, до якого повернувся',
  ar: 'مرتبطًا بالحساب الذي عاد إليه',
  hi: 'उस अकाउंट से जुड़ा रहता है जिस पर वह लौटा था',
  id: 'terhubung ke akun tempat ia kembali',
  ja: '戻ったアカウントに紐づけて残る',
  ko: '돌아간 계정에 연결된 채 남아 있어',
  'zh-Hans': '关联到它恢复到的账号',
  'zh-Hant': '關聯到它恢復到的帳號'
};
for (const page of ['privacy', 'terms']) {
  const h = read('www/' + page + '.html');
  const en = part(h, 'en');
  const tr = part(h, 'tr');
  if (!en || !tr) fail('www/' + page + '.html lacks an English or a Turkish section');
  if (shape(en) !== shape(tr)) fail('www/' + page + '.html: English has ' + shape(en) + ' headings, lists and paragraphs, Turkish has ' + shape(tr));
  for (const [code, text] of [['en', en], ['tr', tr]]) {
    for (const w of WORDS[page][code]) if (!text.includes(w)) fail(page + ' page (' + code + ') lacks: ' + w);
  }
  if (/Ontario|Kanada hukuk|Kanada mahkeme|Kanada'nın mahkeme/.test(tr)) fail(page + ' page: the Turkish part names Ontario or a Canadian court');
  if (page === 'privacy') for (const [code, text] of [['en', en], ['tr', tr]]) if (!text.includes(LINKED[code])) fail('privacy page (' + code + ') does not say the restored identity record stays linked to its account');
  for (const code of OTHERS) {
    const f = 'www/legal/' + page + '-' + code + '.html';
    if (!fs.existsSync(path.join(root, f))) { fail('missing ' + f); continue; }
    const t = read(f);
    if (page === 'privacy' && !t.includes(LINKED[code])) fail(f + ' does not say the restored identity record stays linked to its account');
    if (shape(part(t, code)) !== shape(en)) fail(f + ' has ' + shape(part(t, code)) + ' headings, lists and paragraphs, English has ' + shape(en));
    if (!t.includes('<html lang="' + code + '"')) fail(f + ' does not name its language');
    if (code === 'ar' && !t.includes('dir="rtl"')) fail(f + ' is not right to left');
    if (!t.includes('<p class="note">')) fail(f + ' does not say it is a translation');
  }
  for (const f of [page + '.html', ...OTHERS.map(c => 'legal/' + page + '-' + c + '.html')]) {
    const t = read('www/' + f);
    for (const w of ['Alazy Inc.', '99 Earl St, Kingston, ON K7L 2G8', 'support@alazy.app']) if (!t.includes(w)) fail(f + ' lacks: ' + w);
    if (/ALAZY INC|Aytu/.test(t)) fail(f + ' names the company in capitals or a person');
    // every link to another page of the site has a file to open
    for (const m of t.matchAll(/href="(\/[^"#]*)"/g)) {
      if (m[1] === '/' || m[1].endsWith('.css')) continue;
      if (!fs.existsSync(path.join(root, 'www', m[1]))) fail(f + ' links to ' + m[1] + ', which is not in www');
    }
  }
}

// the two forms shown before every purchase: the information form and the distance sales contract, in English and in Turkish
for (const [f, code] of [['www/legal/sales.html', 'en'], ['www/legal/sales-tr.html', 'tr']]) {
  const h = read(f);
  for (const w of ['Alazy Inc.', '99 Earl St, Kingston, ON K7L 2G8', 'support@alazy.app', 'id="info"', 'id="contract"']) if (!h.includes(w)) fail(f + ' lacks: ' + w);
  if (!part(h, code)) fail(f + ' lacks its ' + code + ' section');
  if (/ALAZY INC|Aytu/.test(h)) fail(f + ' names the company in capitals or a person');
  if (code === 'tr' && /Ontario|Kanada mahkeme/.test(h)) fail(f + ' names Ontario or a Canadian court');
  for (const m of h.matchAll(/href="(\/[^"#]*)"/g)) if (!fs.existsSync(path.join(root, 'www', m[1]))) fail(f + ' links to ' + m[1] + ', which is not in www');
}

// the page that deletes an account on the web: English and Turkish, each with the controls the script looks for, and nothing inline
{
  const h = read('www/delete.html');
  const en = part(h, 'en');
  const tr = part(h, 'tr');
  if (!en || !tr) fail('www/delete.html lacks an English or a Turkish section');
  if (shape(en) !== shape(tr)) fail('www/delete.html: English has ' + shape(en) + ' headings, lists and paragraphs, Turkish has ' + shape(tr));
  for (const [code, text] of [['en', en], ['tr', tr]]) {
    if (!text.includes('<div class="web" data-l="' + code + '">')) fail('www/delete.html (' + code + ') has no web block');
    for (const c of ['apple', 'google', 'sure', 'go', 'stop', 'status']) if (!new RegExp('class="' + c + '[" ]').test(text)) fail('www/delete.html (' + code + ') lacks .' + c);
    if (!text.includes('support@alazy.app')) fail('www/delete.html (' + code + ') lacks the support address');
  }
  for (const s of ['account', 'apple', 'google', 'delete']) if (!h.includes('<script src="/js/' + s + '.js"></script>')) fail('www/delete.html does not load ' + s + '.js');
  if (/<script(?![^>]*src=)|\sstyle=|\son\w+=/.test(h)) fail('www/delete.html has inline script or style, which the page policy refuses');
  if (/ALAZY INC|Aytu/.test(h)) fail('www/delete.html names the company in capitals or a person');
  const js = read('www/js/delete.js');
  if ((js.match(/existing: true/g) || []).length !== 1 || !/Account\.call\('POST', '\/api\/' \+ via/.test(js)) fail('www/delete.js must sign in only with existing: true');
  for (const m of h.matchAll(/href="(\/[^"#]*)"/g)) if (!fs.existsSync(path.join(root, 'www', m[1]))) fail('www/delete.html links to ' + m[1] + ', which is not in www');
}

// the legal pages call the daily wheel by the name the game gives it, never a roulette
for (const f of fs.readdirSync(path.join(root, 'www/legal'))) {
  const m = /ruleta|roleta|roulette|ルーレット|룰렛|Glücksrad|рулетк|روليت|ruota della fortuna|roue de la fortune/i.exec(read('www/legal/' + f));
  if (m) fail('www/legal/' + f + ' says "' + m[0] + '" for the wheel');
}

// the sign-in line names both pages in every language, and the links in the game and the shop open pages that exist
for (const code of ['en', 'tr', ...OTHERS]) {
  if (code !== 'en' && code !== 'tr') vm.runInContext(read('www/js/lang/' + code + '.js'), cx, { filename: code + '.js' });
  const line = get(S[code], 'signin.agree');
  if (typeof line !== 'string' || (line.match(/\[[^\]]+\]/g) || []).length !== 2 || /[\[\]]/.test(line.replace(/\[[^\]]+\]/g, ''))) fail('signin.agree in ' + code + ' needs exactly two bracketed link texts');
  if (typeof get(S[code], 'set.terms') !== 'string') fail('set.terms is missing in ' + code);
}
for (const f of fs.readdirSync(path.join(root, 'www/js')).filter(f => f.endsWith('.js')).map(f => 'www/js/' + f).concat(['www/index.html'])) {
  for (const m of read(f).matchAll(/https:\/\/amerikano\.pages\.dev\/([\w./-]*)/g)) {
    const p = m[1];
    if (p && !fs.existsSync(path.join(root, 'www', p)) && !fs.existsSync(path.join(root, 'www', p + '.html'))) fail(f + ' links to /' + p + ', which is not in www');
  }
}

if (bad.length) {
  for (const m of bad) console.log(m);
  process.exit(1);
}
console.log('static checks passed');
