var Card = (function () {
  const W = 1080;
  const H = 1350;
  const PARTS = ['skin', 'eyes', 'hair', 'acc'];
  const STAR = 'M50 3L59.9 26 83.2 16.8 74 40.1 97 50 74 59.9 83.2 83.2 59.9 74 50 97 40.1 74 16.8 83.2 26 59.9 3 50 26 40.1 16.8 16.8 40.1 26z';
  const plugin = n => window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform() && window.Capacitor.Plugins && window.Capacitor.Plugins[n];

  const image = src => new Promise(res => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => res(null);
    i.src = src;
  });

  // The card of a won match: the felt, the logo, the name and face of the winner, each seat's final points and the invite link. It carries no
  // chips, stakes or amounts. info is {name, avatar, seats: [{name, score}] best first, link}; the texts it drew come back with the canvas.
  async function draw(info) {
    const texts = [];
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    const parts = await Promise.all(PARTS.map(p => image('img/avatar/' + p + '.png')));
    await Promise.all(['400 40px "Yeseva One"', '700 40px "Alegreya Sans"'].map(f => document.fonts.load(f).catch(() => {})));
    g.direction = I18n.lang() === 'ar' ? 'rtl' : 'ltr';

    const felt = g.createRadialGradient(W / 2, H * .4, 80, W / 2, H * .5, H * .8);
    felt.addColorStop(0, '#2F7D4E');
    felt.addColorStop(1, '#17492F');
    g.fillStyle = felt;
    g.fillRect(0, 0, W, H);
    g.strokeStyle = '#2E1B0E';
    g.lineWidth = 36;
    g.strokeRect(18, 18, W - 36, H - 36);
    g.strokeStyle = '#F2CF63';
    g.lineWidth = 4;
    g.strokeRect(44, 44, W - 88, H - 88);

    // the text is shrunk until it fits its width
    const say = (s, x, y, px, color, face, align, max) => {
      let size = px;
      g.font = (face === 'serif' ? '400 ' : '700 ') + size + 'px ' + (face === 'serif' ? '"Yeseva One"' : '"Alegreya Sans"') + ', sans-serif';
      while (max && g.measureText(s).width > max && size > 16) {
        size -= 2;
        g.font = g.font.replace(/\d+px/, size + 'px');
      }
      g.fillStyle = color;
      g.textAlign = align || 'center';
      g.textBaseline = 'alphabetic';
      g.fillText(s, x, y);
      texts.push(s);
    };

    g.fillStyle = '#F2CF63';
    g.save();
    g.translate(W / 2 - 285, 95);
    g.scale(1.2, 1.2);
    g.fill(new Path2D(STAR));
    g.restore();
    say('Amerikano', W / 2 + 60, 190, 92, '#F6ECD2', 'serif', 'center', 520);

    const cx = W / 2;
    const cy = 420;
    g.save();
    g.beginPath();
    g.arc(cx, cy, 130, 0, Math.PI * 2);
    g.fillStyle = '#F6ECD2';
    g.fill();
    g.clip();
    const k = 4;
    parts.forEach((img, i) => {
      if (!img || (PARTS[i] === 'acc' && !info.avatar[i])) return;
      g.imageSmoothingEnabled = false;
      g.drawImage(img, info.avatar[i] * 66, 0, 66, 66, cx - 35 * k, cy - 38 * k, 66 * k, 66 * k);
    });
    g.restore();
    g.beginPath();
    g.arc(cx, cy, 130, 0, Math.PI * 2);
    g.strokeStyle = '#F2CF63';
    g.lineWidth = 10;
    g.stroke();

    say(t('wc.won'), cx, 655, 88, '#F2CF63', 'serif', 'center', W - 200);
    say(info.name, cx, 735, 56, '#F6ECD2', 'sans', 'center', W - 240);

    g.strokeStyle = 'rgba(246, 236, 210, .35)';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(200, 790);
    g.lineTo(W - 200, 790);
    g.stroke();
    info.seats.forEach((s, i) => {
      const y = 870 + i * 82;
      const color = i === 0 ? '#F2CF63' : '#F6ECD2';
      say(s.name, 200, y, 46, color, 'sans', 'left', 560);
      // isolated, so a negative score keeps its sign on the left in right-to-left text
      say('\u2066' + s.score + '\u2069', W - 200, y, 46, color, 'sans', 'right');
    });

    if (info.link) say(info.link, cx, 1230, 40, '#F6ECD2', 'sans', 'center', W - 160);
    return { canvas: c, texts: texts };
  }

  const blob = c => new Promise(res => c.toBlob(res, 'image/png'));

  // Native: the picture goes to the cache and the system's share sheet. Web: the share sheet with the file where the browser has one,
  // otherwise a download.
  async function share(info) {
    const { canvas } = await draw(info);
    const text = info.link ? t('wc.text') + ' ' + info.link : t('wc.text');
    const fs = plugin('Filesystem');
    const sh = plugin('Share');
    if (fs && sh) {
      const data = canvas.toDataURL('image/png').split(',')[1];
      const f = await fs.writeFile({ path: 'amerikano-win.png', data: data, directory: 'CACHE' });
      return sh.share({ text: text, files: [f.uri], dialogTitle: t('wc.share') });
    }
    const b = await blob(canvas);
    const file = new File([b], 'amerikano-win.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) return navigator.share({ files: [file], text: text });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = 'amerikano-win.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  return { draw: draw, share: share, W: W, H: H };
})();
