// the invite page: keeps the code in the link for the first sign-in on this browser
(function () {
  const m = /\/r\/([ABCDEFGHJKMNPQRSTUVWXYZ2-9]{8})\/?$/.exec(location.pathname);
  try {
    if (m && !localStorage.getItem('amerikano.ref')) localStorage.setItem('amerikano.ref', JSON.stringify(m[1]));
  } catch (e) { /* no storage, the code is lost */ }
})();
