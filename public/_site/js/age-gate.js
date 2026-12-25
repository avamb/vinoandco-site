/*
 * Age gate 18+ (replaces the WordPress age-gate plugin, JS mode).
 * Loaded blocking in <head>: a visitor who already confirmed never sees the gate.
 * While the gate is open the rest of the page is `inert` (screen readers) and Tab cycles inside the window.
 * Cookie "age_gate" as on WordPress: session cookie, or 1 year with "Remember me".
 */
(function () {
  var NAME = 'age_gate';
  var root = document.documentElement;
  var passed = document.cookie.split('; ').some(function (c) { return c.indexOf(NAME + '=1') === 0; });
  if (passed) {
    root.classList.add('age-gate-passed');
    return;
  }
  root.classList.add('age-gate-open');

  // The page is still being parsed, and islands and scripts add their own nodes later: every child
  // of <body> except the gate is closed as soon as it appears.
  var closed = [];
  function closePage() {
    if (!document.body) return;
    Array.prototype.forEach.call(document.body.children, function (el) {
      if (el.hasAttribute('data-age-gate') || el.hasAttribute('inert')) return;
      el.setAttribute('inert', '');
      closed.push(el);
    });
  }
  var inBody = new MutationObserver(closePage);
  var forBody = new MutationObserver(function () {
    if (!document.body) return;
    forBody.disconnect();
    inBody.observe(document.body, { childList: true });
    closePage();
  });
  forBody.observe(root, { childList: true });
  function openPage() {
    inBody.disconnect();
    closed.forEach(function (el) { el.removeAttribute('inert'); });
    closed = [];
  }

  document.addEventListener('DOMContentLoaded', function () {
    var wrapper = document.querySelector('[data-age-gate]');
    var form = document.querySelector('[data-age-gate-form]');
    if (!wrapper || !form) return openPage();
    var errors = form.querySelector('[data-age-gate-errors]');
    var remember = form.querySelector('[data-age-gate-remember]');
    var yes = form.querySelector('.age-gate__submit--yes');
    if (yes) yes.focus();
    function cycle(e) {
      if (e.key !== 'Tab') return;
      var items = form.querySelectorAll('button, input');
      if (!items.length) return;
      e.preventDefault();
      var i = Array.prototype.indexOf.call(items, document.activeElement);
      var next = i < 0 ? (e.shiftKey ? items.length - 1 : 0) : (i + (e.shiftKey ? -1 : 1) + items.length) % items.length;
      items[next].focus();
    }
    document.addEventListener('keydown', cycle);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = e.submitter;
      if (btn && btn.value === '1') {
        var c = NAME + '=1; path=/; SameSite=Lax';
        if (location.protocol === 'https:') c += '; Secure';
        if (remember && remember.checked) c += '; max-age=31536000';
        document.cookie = c;
        root.classList.remove('age-gate-open');
        root.classList.add('age-gate-passed');
        openPage();
        document.removeEventListener('keydown', cycle);
        // the window disappears: keyboard and screen reader continue at the start of the page content
        var main = document.querySelector('main');
        if (main) {
          main.setAttribute('tabindex', '-1');
          main.addEventListener('blur', function () { main.removeAttribute('tabindex'); }, { once: true });
          main.focus({ preventScroll: true });
        }
      } else if (errors) {
        errors.textContent = form.getAttribute('data-error') || '';
      }
    });
  });
})();
