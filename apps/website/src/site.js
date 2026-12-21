// Onframe site: theme toggle and mobile menu. No tracking, no network requests.
(function () {
  var root = document.documentElement;
  var saved = null;
  try { saved = localStorage.getItem('of-theme'); } catch (e) {}
  if (saved === 'light' || saved === 'dark') root.setAttribute('data-theme', saved);
  var tbtn = document.querySelector('[data-theme-toggle]');
  if (tbtn) {
    tbtn.addEventListener('click', function () {
      var cur = root.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
      var next = cur === 'light' ? 'dark' : 'light';
      root.setAttribute('data-theme', next);
      try { localStorage.setItem('of-theme', next); } catch (e) {}
    });
  }
  var menu = document.querySelector('[data-menu-toggle]');
  var nav = document.getElementById('site-nav');
  if (menu && nav) {
    menu.addEventListener('click', function () {
      var open = nav.getAttribute('data-open') === 'true';
      nav.setAttribute('data-open', String(!open));
      menu.setAttribute('aria-expanded', String(!open));
    });
    nav.addEventListener('click', function (e) {
      if (e.target.tagName === 'A') { nav.setAttribute('data-open', 'false'); menu.setAttribute('aria-expanded', 'false'); }
    });
  }
})();
