/**
 * The one script on the site, and why it exists.
 *
 * Every page here is rendered at build time and shipped as static HTML, and until now that meant
 * literally no JavaScript, asserted by a test. That was the right default and it stopped being
 * enough: a board rendered at deploy time cannot tell a visitor whether a newer night has landed in
 * the archive since, and "clone the repo and run it" is not an answer for somebody reading a page.
 *
 * So exactly one script, on the two pages that carry the live control, doing three things: read the
 * archive's status, let somebody trigger a refresh at most once an hour, and say what happened. The
 * pages still render and read completely with it blocked, which is the property worth keeping: the
 * control is an enhancement on top of a page that already works.
 *
 * No toast library, no modal library, no dependency. `dependencies` in package.json is empty and a
 * preflight check keeps it that way, and nothing here loads from another origin. It is a dialog
 * element and a list of divs, which is what those libraries are.
 */

export const CLIENT_FILE = 'app.js';

/**
 * The script, as source, written to `public/app.js` by the build.
 *
 * Kept as a string rather than a compiled bundle because there is no bundler in this repository and
 * adding one to ship forty lines would be the tail wagging the dog. It is plain ES2019 that every
 * browser this decade runs, and it is served from our own origin.
 */
export const CLIENT_SOURCE = String.raw`
/* PriceGuard — the live control. Enhancement only: the page is complete without it. */
(function () {
  'use strict';

  var root = document.querySelector('[data-live]');
  if (!root) return;

  /* ---- toasts ------------------------------------------------------------------------------ */
  var stack = document.createElement('div');
  stack.className = 'toasts';
  stack.setAttribute('role', 'status');
  stack.setAttribute('aria-live', 'polite');
  document.body.appendChild(stack);

  function toast(kind, title, body) {
    var el = document.createElement('div');
    el.className = 'toast toast-' + kind;
    var h = document.createElement('p');
    h.className = 'toast-title';
    h.textContent = title;
    el.appendChild(h);
    if (body) {
      var p = document.createElement('p');
      p.className = 'toast-body';
      p.textContent = body;
      el.appendChild(p);
    }
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', 'Dismiss');
    close.textContent = '×';
    close.addEventListener('click', function () { remove(el); });
    el.appendChild(close);
    stack.appendChild(el);
    /* Long enough to read a sentence; an error stays until dismissed. */
    if (kind !== 'error') setTimeout(function () { remove(el); }, 7000);
  }

  function remove(el) {
    if (!el.parentNode) return;
    el.classList.add('toast-out');
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 180);
  }

  /* ---- elements the page rendered for us ---------------------------------------------------- */
  var button = root.querySelector('[data-live-trigger]');
  var since = root.querySelector('[data-live-since]');
  var dialog = root.querySelector('[data-live-dialog]');
  var confirmBtn = root.querySelector('[data-live-confirm]');
  var cancelBtn = root.querySelector('[data-live-cancel]');
  var detail = root.querySelector('[data-live-detail]');

  function ago(iso) {
    var ms = Date.now() - Date.parse(iso);
    if (!isFinite(ms) || ms < 0) return 'just now';
    var mins = Math.round(ms / 60000);
    if (mins < 1) return 'less than a minute ago';
    if (mins < 60) return mins + (mins === 1 ? ' minute ago' : ' minutes ago');
    var hours = Math.round(mins / 60);
    if (hours < 24) return hours + (hours === 1 ? ' hour ago' : ' hours ago');
    var days = Math.round(hours / 24);
    return days + (days === 1 ? ' day ago' : ' days ago');
  }

  function setBusy(busy) {
    if (!button) return;
    button.disabled = busy;
    button.setAttribute('aria-busy', busy ? 'true' : 'false');
    button.textContent = busy ? 'Refreshing…' : 'Refresh now';
  }

  /* ---- read the archive's status ------------------------------------------------------------ */
  function loadStatus() {
    return fetch('/api/status', { headers: { accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (s) {
        if (!s || s.ok !== true) throw new Error(s && s.error ? s.error : 'no answer');
        root.setAttribute('data-live-ready', 'true');
        if (since) {
          since.textContent = s.newestCapturedAt
            ? 'Archive holds ' + s.captures + ' captures across ' + s.collectors +
              ' collectors, newest ' + ago(s.newestCapturedAt) + '.'
            : 'The archive is empty.';
        }
        if (button) {
          button.hidden = false;
          if (!s.canRefreshNow && s.nextRefreshAllowedAt) {
            var mins = Math.max(1, Math.ceil((Date.parse(s.nextRefreshAllowedAt) - Date.now()) / 60000));
            button.disabled = true;
            button.textContent = 'Refreshed recently · ' + mins + ' min';
          } else {
            button.disabled = false;
            button.textContent = 'Refresh now';
          }
        }
      })
      .catch(function (error) {
        root.setAttribute('data-live-ready', 'false');
        if (since) since.textContent = 'Live status unavailable. The board below is the committed data.';
        if (button) button.hidden = true;
        toast('error', 'Could not reach the archive', String(error.message || error));
      });
  }

  /* ---- trigger ----------------------------------------------------------------------------- */
  function trigger() {
    setBusy(true);
    fetch('/api/refresh', { method: 'POST', headers: { accept: 'application/json' } })
      .then(function (r) { return r.json().then(function (b) { return { status: r.status, body: b }; }); })
      .then(function (res) {
        var b = res.body || {};
        if (res.status === 429) {
          toast('warn', 'Not yet', b.message || 'One refresh an hour, shared by everybody.');
        } else if (res.status === 200 && b.ok) {
          toast(
            'success',
            'Refreshed from the archive',
            b.skus + ' SKUs, ' + b.pricesConfirmed + ' of ' + b.pricesTotal +
              ' prices confirmed by the last run, ' + b.changedCells + ' moved overnight.',
          );
          if (detail) {
            detail.hidden = false;
            detail.textContent =
              'Read from the archive at ' + new Date(b.refreshedAt).toUTCString() + ': ' +
              b.captures + ' captures, newest ' + ago(b.newestCapturedAt) + '.';
          }
        } else {
          toast('error', 'Refresh failed', b.error || ('HTTP ' + res.status));
        }
      })
      .catch(function (error) {
        toast('error', 'Refresh failed', String(error.message || error));
      })
      .then(function () {
        setBusy(false);
        loadStatus();
      });
  }

  /* ---- the confirm step -------------------------------------------------------------------- */
  if (button && dialog) {
    button.addEventListener('click', function () {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else trigger();
    });
    if (cancelBtn) cancelBtn.addEventListener('click', function () { dialog.close(); });
    if (confirmBtn) confirmBtn.addEventListener('click', function () { dialog.close(); trigger(); });
  } else if (button) {
    button.addEventListener('click', trigger);
  }

  loadStatus();
})();
`.trimStart();
