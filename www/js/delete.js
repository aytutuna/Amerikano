// apple.js and google.js ask I18n only for the language of their buttons
var I18n = { lang: () => (navigator.language || '').slice(0, 2) === 'tr' ? 'tr' : 'en' };

// The page that deletes an account. Both sign-ins ask for an account that already exists and never make one; the key they give
// is kept in a variable only, used for one deletion and then dropped.
(function () {
  const TEXT = {
    en: {
      busy: 'Signing in...',
      none: 'There is no account for this sign-in.',
      fail: 'That did not work. Try again, or write to support@alazy.app.',
      reauth: 'Apple needs one more sign-in before this account can be deleted. Press Sign in with Apple again.',
      done: 'The account has been deleted.'
    },
    tr: {
      busy: 'Giriş yapılıyor...',
      none: 'Bu girişe ait bir hesap yok.',
      fail: 'Olmadı. Tekrar dene ya da support@alazy.app adresine yaz.',
      reauth: 'Bu hesabın silinebilmesi için Apple ile bir kez daha giriş yapman gerekiyor. Apple ile giriş yap\'a yeniden bas.',
      done: 'Hesap silindi.'
    }
  };

  function block(el) {
    const T = TEXT[el.dataset.l];
    const apple = el.querySelector('.apple');
    const google = el.querySelector('.google');
    const sure = el.querySelector('.sure');
    const status = el.querySelector('.status');
    let key = null;
    const say = s => { status.textContent = s || ''; };

    function ask(c, via) {
      key = null;
      say(T.busy);
      Account.call('POST', '/api/' + via, Object.assign({}, c, { existing: true })).then(k => {
        key = k;
        say('');
        sure.hidden = false;
      }, e => say(e.message === 'noaccount' ? T.none : T.fail));
    }

    function stop(msg) {
      // the sign-in made a session on the server; ending it keeps the ten a player may hold for their own devices
      if (key) Account.call('POST', '/api/signout', undefined, key).catch(() => {});
      key = null;
      sure.hidden = true;
      say(msg);
    }

    if (Apple.can()) {
      apple.hidden = false;
      apple.addEventListener('click', () => Apple.signIn().then(c => ask(c, 'apple'), e => { if (!e.cancelled) say(T.fail); }));
    }
    // Google's button hands its token to one callback, so it is drawn once, in the language of the browser
    if (Google.can() && el.dataset.l === I18n.lang()) {
      google.hidden = false;
      Google.render(google, c => ask(c, 'google'));
    }
    el.querySelector('.stop').addEventListener('click', () => stop(''));
    el.querySelector('.go').addEventListener('click', () => {
      const k = key;
      if (!k) return;
      Account.call('DELETE', '/api/me', undefined, k).then(() => { key = null; stop(T.done); }, e => stop(e.message === 'reauth' ? T.reauth : T.fail));
    });
  }

  document.querySelectorAll('.web').forEach(block);
  if (Apple.can()) Apple.warm();
})();
