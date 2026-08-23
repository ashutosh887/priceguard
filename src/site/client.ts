/**
 * The one script on the site, and why it exists.
 *
 * Every page here is rendered at build time and shipped as static HTML, and until recently that
 * meant literally no JavaScript, asserted by a test. That was the right default and it stopped being
 * enough: a board rendered at deploy time cannot tell a visitor whether a newer night has landed in
 * the store since, it cannot show a price ageing past its freshness window, and "clone the repo and
 * run it" is not an answer for somebody reading a page.
 *
 * So exactly one script, on the pages that carry the live control, doing four things: reveal the
 * control, say which store is answering and what a refresh costs, recompute the board when somebody
 * asks, and then repaint the cells that are on screen. The pages still render and read completely
 * with it blocked, which is the property worth keeping: the control is an enhancement on top of a
 * page that already works.
 *
 * Two rules it did not follow before, and now does.
 *
 * 1. **The control never disappears.** The old version hid the button and threw an error toast
 *    whenever `/api/status` failed, which the Atlas access list made every single page load. A
 *    visitor got a broken-looking page and no way to try anything. The button is revealed
 *    unconditionally now, and a store that is not answering is a quiet sentence in the panel. Toasts
 *    are for things the visitor caused.
 * 2. **A refresh visibly refreshes.** The old version put six numbers in a toast and left the grid
 *    exactly as the deploy rendered it, which made "refresh" a claim rather than an action.
 *    `POST /api/refresh` now returns the recomputed board and this patches the cells in place: every
 *    price, every confirmation line, the stale and moved markers, the cheapest-retailer column, the
 *    buyer's own-price column, the overnight frame, the counters, and the surface bar. It patches
 *    whatever rows the page happens to have rendered, so it works the same on the four-row preview
 *    as on the full grid.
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
 * adding one to ship a couple of hundred lines would be the tail wagging the dog. It is plain ES5
 * that every browser this decade runs, and it is served from our own origin.
 */
export const CLIENT_SOURCE = String.raw`
/* PriceGuard, the live control. Enhancement only: the page is complete without it. */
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
    if (kind !== 'error') setTimeout(function () { remove(el); }, 9000);
  }

  function remove(el) {
    if (!el.parentNode) return;
    el.classList.add('toast-out');
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 180);
  }

  /* ---- elements the page rendered for us ---------------------------------------------------- */
  var button = root.querySelector('[data-live-trigger]');
  var showing = root.querySelector('[data-live-showing]');
  var since = root.querySelector('[data-live-since]');
  var archiveLine = root.querySelector('[data-live-archive]');
  var dialog = root.querySelector('[data-live-dialog]');
  var dialogBody = root.querySelector('[data-live-dialog-body]');
  var confirmBtn = root.querySelector('[data-live-confirm]');
  var cancelBtn = root.querySelector('[data-live-cancel]');
  var detail = root.querySelector('[data-live-detail]');

  /* The control is functional the moment this file runs, and its visibility does not depend on any
     request succeeding. This is the fix for a page that hid its own only control because a database
     it never needed was refusing connections. */
  if (button) button.hidden = false;

  function text(el, value) { if (el) el.textContent = value; }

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

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  function setBusy(busy) {
    if (!button) return;
    button.disabled = busy;
    button.setAttribute('aria-busy', busy ? 'true' : 'false');
    if (busy) button.textContent = 'Recomputing…';
  }

  /* ---- what the panel says ----------------------------------------------------------------- */
  function storeName(source) {
    return source === 'archive'
      ? 'the MongoDB archive'
      : 'the captures committed in this repository';
  }

  function describeStore(s) {
    if (!s.newestCapturedAt) return 'Reading ' + storeName(s.source) + ', which holds nothing yet.';
    return 'Reading ' + storeName(s.source) + ': ' + plural(s.captures, 'capture', 'captures') +
      ' across ' + plural(s.collectors, 'collector', 'collectors') + ', newest ' +
      ago(s.newestCapturedAt) + '.';
  }

  function describeCost(s) {
    if (s.limited) {
      return 'A refresh pulls nights that landed after the last deploy. It spends no Bright Data ' +
        'credits. One an hour, for everybody.';
    }
    return 'A refresh re-runs the projection and repaints the prices below. It spends no Bright ' +
      'Data credits, and there is no limit on it.';
  }

  function dialogCopy(s) {
    if (s.limited) {
      return 'Recomputes the board from the archive. It never runs the scraper, so it spends no ' +
        'Bright Data credits. One refresh an hour, for everybody.';
    }
    return 'Recomputes the board from the captures committed in this repository. It never runs ' +
      'the scraper, so it spends no Bright Data credits.';
  }

  /* ---- read the status --------------------------------------------------------------------- */
  function loadStatus() {
    return fetch('/api/status', { headers: { accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (s) {
        if (!s || s.ok !== true) throw new Error(s && s.error ? s.error : 'no answer');
        root.setAttribute('data-live-ready', 'true');
        root.setAttribute('data-live-source', s.source);
        text(since, describeStore(s));
        text(archiveLine, describeCost(s));
        text(dialogBody, dialogCopy(s));

        if (button) {
          button.hidden = false;
          if (s.canRefreshNow === false && s.nextRefreshAllowedAt) {
            var mins = Math.max(1, Math.ceil((Date.parse(s.nextRefreshAllowedAt) - Date.now()) / 60000));
            button.disabled = true;
            button.textContent = 'Refreshed recently · ' + mins + ' min';
          } else {
            button.disabled = false;
            button.textContent = 'Refresh the board';
          }
        }
      })
      .catch(function () {
        /* No toast. Nobody asked for this request, so nobody should be interrupted by it failing.
           The button stays: pressing it goes to a different endpoint, and if that fails too the
           visitor gets told, because that one they did ask for. */
        root.setAttribute('data-live-ready', 'false');
        text(since, 'The status endpoint is not answering, so this page cannot say whether a ' +
          'newer capture exists.');
        if (button) {
          button.hidden = false;
          button.disabled = false;
          button.textContent = 'Refresh the board';
        }
      });
  }

  /* ---- patch the board in place ------------------------------------------------------------ */

  /* Every row the page rendered, keyed by SKU. Built fresh on each refresh and read rather than
     queried per SKU, so a page showing four of twenty-one rows costs one pass and a SKU with no row
     on screen is simply absent. */
  function rowsOnPage() {
    var map = {};
    var found = document.querySelectorAll('[data-sku]');
    for (var i = 0; i < found.length; i += 1) {
      var key = found[i].getAttribute('data-sku');
      if (!key) continue;
      if (!map[key]) map[key] = [];
      map[key].push(found[i]);
    }
    return map;
  }

  /* Marks a value this refresh replaced, then clears the mark. Six seconds is long enough to look
     down the column and find what moved. */
  function markUpdated(cell) {
    cell.setAttribute('data-cell-updated', 'true');
    setTimeout(function () { cell.removeAttribute('data-cell-updated'); }, 6000);
  }

  function patchCell(cellEl, cell) {
    var changedHere = 0;
    var priceEl = cellEl.querySelector('[data-cell-price]');
    var confirmedEl = cellEl.querySelector('[data-cell-confirmed]');
    var deltaEl = cellEl.querySelector('[data-cell-delta]');

    /* A cell with no price element is one nobody tracks, rendered deliberately blank. There is
       nothing to write into it and nothing is wrong with it. */
    if (!priceEl) return 0;

    var label = cell.state === 'missing' && cell.tracked ? 'no price' : cell.priceLabel;
    if (priceEl.textContent !== label) {
      priceEl.textContent = label;
      changedHere += 1;
      markUpdated(cellEl);
    }
    if (confirmedEl && confirmedEl.textContent !== cell.stampLabel) {
      confirmedEl.textContent = cell.stampLabel;
      changedHere += 1;
    }

    cellEl.setAttribute('data-cell-state', cell.state);
    cellEl.setAttribute('data-cell-changed', cell.changed ? 'true' : 'false');
    cellEl.setAttribute('data-cheapest', cell.cheapest ? 'true' : 'false');

    /* Against your own price, when there is one. The board has no own-price column against real
       collectors, so this is normally empty and stays empty. */
    if (deltaEl) deltaEl.textContent = cell.deltaLabel ? cell.deltaLabel : '';

    /* Which way it moved since the capture before it. Same two glyphs and two inks the overnight
       panel above the grid uses, drawn in an element this script owns. */
    var moveEl = cellEl.querySelector('.cell-move');
    if (cell.movePct === null || cell.movePct === 0) {
      if (moveEl && moveEl.parentNode) moveEl.parentNode.removeChild(moveEl);
    } else {
      if (!moveEl) {
        moveEl = document.createElement('span');
        moveEl.className = 'cell-move';
        var priceLine = priceEl.parentNode;
        if (priceLine) priceLine.appendChild(moveEl);
      }
      moveEl.setAttribute('data-direction', cell.movePct < 0 ? 'down' : 'up');
      moveEl.textContent = (cell.movePct < 0 ? '▼' : '▲') + Math.abs(cell.movePct) + '%';
    }

    return changedHere;
  }

  function patchVerdict(rowEl, row) {
    var cheapestEl = rowEl.querySelector('[data-verdict-cheapest]');
    var gapEl = rowEl.querySelector('[data-verdict-gap]');
    var noteEl = rowEl.querySelector('[data-verdict-note]');

    if (row.note !== null) {
      if (noteEl) noteEl.textContent = row.note;
      /* The row switched between "two retailers to compare" and "not enough to compare". That is a
         different shape of cell, not a different number, so it is reported rather than faked. */
      return cheapestEl || gapEl ? 1 : 0;
    }

    if (!cheapestEl || !gapEl) return noteEl ? 1 : 0;

    /* The display name comes off the column header the page already rendered, so there is no
       second copy of the retailer labels in the browser to drift from the one in the renderer. */
    var head = row.cheapestRetailer
      ? document.querySelector('[data-retailer-head="' + row.cheapestRetailer + '"]')
      : null;
    if (head && head.textContent) cheapestEl.textContent = head.textContent.trim();
    if (row.gapLabel !== null) gapEl.textContent = row.gapLabel;
    gapEl.setAttribute('data-verdict-acting', row.worthActing ? 'true' : 'false');
    return 0;
  }

  /* The Yours column. Written only when the payload carries a price: an absent one means the
     own-price book was not reachable where the recompute ran, not that the price is gone, and
     blanking a rendered price on that would be the exact confident-wrong-number this site exists
     to prevent. */
  function patchOwnColumn(rowEl, row) {
    if (row.own === null) return 0;
    var el = rowEl.querySelector('[data-own-price]');
    if (!el || el.textContent === row.ownLabel) return 0;
    el.textContent = row.ownLabel;
    return 1;
  }

  /* The overnight frame above the grid. It narrates one SKU's move, so it patches only when the
     recompute crowned the same mover on the same row; anything else is a different shape of frame,
     which is reported rather than rebuilt in the browser. */
  function patchFrame(board, report) {
    var frame = board.frame;
    var frameEl = document.querySelector('[data-frame]');
    if (!frame || !frameEl) return;

    var row = null;
    for (var i = 0; i < board.rows.length; i += 1) {
      if (board.rows[i].sku === frame.sku) {
        row = board.rows[i];
        break;
      }
    }
    if (!row) return;

    var ownEl = frameEl.querySelector('[data-frame-own]');
    var markEl = frameEl.querySelector('[data-frame-undercut]');
    var moveEl = frameEl.querySelector('[data-frame-move]');
    var renderedMover = moveEl ? nearestRetailer(moveEl) : null;
    var shapeChanged =
      (row.own === null) !== (ownEl === null) ||
      row.undercut !== (markEl !== null) ||
      renderedMover !== frame.mover;
    if (shapeChanged) {
      report.reshaped += 1;
      return;
    }

    var values = 0;
    if (ownEl && ownEl.textContent !== row.ownLabel) {
      ownEl.textContent = row.ownLabel;
      values += 1;
    }
    var noteEl = frameEl.querySelector('[data-frame-own-note]');
    if (noteEl) {
      var note = row.undercut ? 'undercut on this SKU' : 'your price';
      if (noteEl.textContent !== note) {
        noteEl.textContent = note;
        values += 1;
      }
    }

    var blocks = frameEl.querySelectorAll('[data-frame-retailer]');
    for (var b = 0; b < blocks.length; b += 1) {
      var block = blocks[b];
      var retailer = block.getAttribute('data-frame-retailer');
      var cell = null;
      for (var c = 0; c < row.cells.length; c += 1) {
        if (row.cells[c].retailer === retailer) cell = row.cells[c];
      }
      if (!cell) continue;

      var priceEl = block.querySelector('[data-frame-price]');
      if (priceEl && priceEl.textContent !== cell.priceLabel) {
        priceEl.textContent = cell.priceLabel;
        values += 1;
      }
      var stampEl = block.querySelector('[data-frame-stamp]');
      var stamp = cell.price === null ? 'not sold here' : cell.stampLabel;
      if (stampEl && stampEl.textContent !== stamp) {
        stampEl.textContent = stamp;
        values += 1;
      }
      if (frame.mover === retailer && moveEl) {
        var moved =
          cell.movePct === null || cell.movePct === 0
            ? ''
            : (cell.movePct < 0 ? '▼' : '▲') + Math.abs(cell.movePct) + '%';
        if (moveEl.textContent !== moved) {
          moveEl.textContent = moved;
          values += 1;
        }
        var sentenceEl = block.querySelector('[data-frame-sentence]');
        if (
          sentenceEl &&
          frame.moveSentence !== null &&
          sentenceEl.textContent !== frame.moveSentence
        ) {
          sentenceEl.textContent = frame.moveSentence;
          values += 1;
        }
      }
    }
    report.values += values;
  }

  /* The frame names its blocks by retailer, but the move marker sits deeper in one of them. */
  function nearestRetailer(el) {
    var here = el;
    while (here && here !== document.body) {
      if (here.getAttribute && here.getAttribute('data-frame-retailer')) {
        return here.getAttribute('data-frame-retailer');
      }
      here = here.parentNode;
    }
    return null;
  }

  function patchStats(stats) {
    for (var i = 0; i < stats.length; i += 1) {
      var stat = stats[i];
      var tile = document.querySelector('[data-stat="' + stat.key + '"]');
      if (!tile) continue;
      var value = tile.querySelector('[data-stat-value]');
      var unit = tile.querySelector('[data-stat-unit]');
      var dd = tile.querySelector('dd');
      if (value) value.textContent = stat.value;
      if (unit && stat.unit) unit.textContent = stat.unit;
      if (dd) dd.setAttribute('data-stat-verdict', stat.verdict);
    }
  }

  function patchSurface(board) {
    var path = document.querySelector('[data-surface-path]');
    var meta = document.querySelector('[data-surface-meta]');
    if (path) path.textContent = board.surfacePath;
    if (meta) meta.textContent = board.surfaceMeta;
  }

  /* Returns what it actually did, so the toast can say it rather than guess. */
  function applyBoard(board) {
    var onPage = rowsOnPage();
    var report = { rows: 0, values: 0, reshaped: 0 };

    for (var i = 0; i < board.rows.length; i += 1) {
      var row = board.rows[i];
      var els = onPage[row.sku];
      if (!els) continue;
      for (var e = 0; e < els.length; e += 1) {
        var rowEl = els[e];
        report.rows += 1;
        for (var c = 0; c < row.cells.length; c += 1) {
          var cell = row.cells[c];
          var cellEl = rowEl.querySelector('[data-retailer="' + cell.retailer + '"]');
          if (cellEl) report.values += patchCell(cellEl, cell);
        }
        report.reshaped += patchVerdict(rowEl, row);
        report.values += patchOwnColumn(rowEl, row);
      }
    }

    patchFrame(board, report);
    patchStats(board.stats);
    patchSurface(board);
    return report;
  }

  /* ---- what happened, said plainly -------------------------------------------------------- */
  function reportRefresh(body) {
    var report = body.board ? applyBoard(body.board) : { rows: 0, values: 0, reshaped: 0 };
    var read = plural(body.captures, 'capture', 'captures') + ' from ' + storeName(body.source);

    /* The page was built from the committed captures, and the heading said so truthfully until
       this moment. Once the archive has been pulled it is no longer what is on screen. */
    if (body.source === 'archive') text(showing, 'Showing the MongoDB archive, recomputed just now');

    if (report.values > 0) {
      toast(
        'success',
        body.source === 'archive' ? 'Refreshed from the archive' : 'Board recomputed',
        'Read ' + read + '. ' + plural(report.values, 'value', 'values') + ' on this page changed, ' +
          'across ' + plural(report.rows, 'row', 'rows') + '.',
      );
    } else {
      /* The honest case, and the common one on the committed captures: the recompute agreed with
         what was already on screen. Saying "refreshed" here would be a lie about a number. */
      toast(
        'note',
        'Nothing moved',
        'Read ' + read + ' and recomputed the board. Every price matches what was already on this ' +
          'page.',
      );
    }

    if (detail) {
      detail.hidden = false;
      var lines =
        'Recomputed at ' + new Date(body.refreshedAt).toUTCString() + ' from ' + read + ': ' +
        body.skus + ' SKUs, ' + body.pricesConfirmed + ' of ' + body.pricesTotal +
        ' prices current on each shop’s page, ' + body.changedCells +
        ' moved since the night before. No retailer page was loaded, so no Bright Data credit ' +
        'was spent.';
      if (report.reshaped > 0) {
        lines += ' ' + plural(report.reshaped, 'row', 'rows') + ' changed shape rather than value; ' +
          'reload the page to see them.';
      }
      detail.textContent = lines;
    }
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
          reportRefresh(b);
        } else if (b.reason === 'no-captures') {
          /* Nothing broke and nothing is wrong with what is on screen, so this is not an error
             toast. The store answered, it was empty, and the board below is still the one the
             build rendered from committed captures. */
          toast('warn', 'Nothing to recompute', b.message || 'The store answered with no captures.');
        } else {
          toast('error', 'The refresh failed', b.message || b.error || ('HTTP ' + res.status));
        }
      })
      .catch(function (error) {
        toast('error', 'The refresh failed', String(error.message || error));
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

  /* ---- ordering the grid ------------------------------------------------------------------- */

  /* The chips the board rendered for re-ordering its rows, dead in the markup until here. Sorting
     reads the cells the page already rendered: a price is its digits, the gap is the first number
     in the verdict column. Nothing is recomputed and no fact is invented. */
  var sortBar = document.querySelector('[data-sort-bar]');
  var sortTbody = sortBar ? document.querySelector('table.grid-table tbody') : null;
  var sortRows = sortTbody
    ? Array.prototype.slice.call(sortTbody.querySelectorAll('tr'))
    : [];
  var sortKey = 'default';

  function digits(text) {
    var n = Number(String(text).replace(/[^0-9]/g, ''));
    return isFinite(n) ? n : Infinity;
  }

  function priceOf(tr, retailer) {
    var cell = tr.querySelector('[data-retailer="' + retailer + '"]');
    var p = cell ? cell.querySelector('[data-cell-price]') : null;
    var t = p && p.textContent ? p.textContent : '';
    if (t === '' || t.indexOf('no price') !== -1) return Infinity;
    return digits(t);
  }

  function gapOf(tr) {
    var g = tr.querySelector('[data-verdict-gap]');
    if (!g) return 0;
    return digits(g.textContent) || 0;
  }

  function applySort() {
    if (!sortTbody || !sortBar) return;

    /* Brand order is the order the projection decided, group headers included. */
    if (sortKey === 'default') {
      for (var i = 0; i < sortRows.length; i += 1) {
        sortRows[i].style.display = '';
        sortTbody.appendChild(sortRows[i]);
      }
      return;
    }

    var skus = [];
    for (var j = 0; j < sortRows.length; j += 1) {
      if (sortRows[j].className.indexOf('sku-row') !== -1) skus.push(sortRows[j]);
      else sortRows[j].style.display = 'none';
    }
    skus.sort(function (a, b) {
      if (sortKey === 'gap') return gapOf(b) - gapOf(a);
      return priceOf(a, sortKey.slice(6)) - priceOf(b, sortKey.slice(6));
    });
    for (var k = 0; k < skus.length; k += 1) sortTbody.appendChild(skus[k]);
  }

  if (sortBar && sortTbody && sortRows.length > 0) {
    sortBar.hidden = false;
    var chips = sortBar.querySelectorAll('[data-sort-key]');
    for (var c = 0; c < chips.length; c += 1) {
      chips[c].addEventListener('click', function (event) {
        var key = event.currentTarget.getAttribute('data-sort-key') || 'default';
        sortKey = key;
        for (var d = 0; d < chips.length; d += 1) {
          chips[d].setAttribute(
            'aria-pressed',
            chips[d] === event.currentTarget ? 'true' : 'false',
          );
        }
        applySort();
      });
    }
  }

  loadStatus();
})();
`.trimStart();
