// M10 S3 spike (throwaway): a chat viewer with v2's features, run by
// app/src/app/viewer-s3.tsx. Not the API (that's T1); a bare bridge to see
// whether photos, GIFs, the picker, full screen and reactions work from a web
// page, and how keyboard GIFs and pasted images reach a web composer.
//
// Host → viewer: window.__host(msg), msg.t = init | rows | image | attached | reply
// Viewer → host: ReactNativeWebView.postMessage(JSON), t = ready | image | open |
//   menu | react | pick | attach | send | older | log | timing

export const S3_VIEWER_HTML = String.raw`<!doctype html>
<html><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover">
<style>
  html, body { margin: 0; height: 100%; background: var(--bg); color: var(--fg);
    font: var(--fs, 16px)/1.35 system-ui, -apple-system, Roboto, sans-serif; -webkit-text-size-adjust: 100%; }
  body { position: fixed; inset: 0; display: flex; flex-direction: column; overflow: hidden; }
  #list { flex: 1; overflow-y: auto; display: flex; flex-direction: column-reverse; gap: 8px; padding: 16px;
    overscroll-behavior: contain; -webkit-overflow-scrolling: touch; }
  .b { max-width: 85%; align-self: flex-start; background: var(--el); border-radius: 16px; padding: 8px 12px;
    -webkit-touch-callout: none; -webkit-user-select: none; user-select: none; }
  .b.me { align-self: flex-end; background: var(--sel); }
  .b.pending { opacity: .6; }
  .meta { font-size: .8em; color: var(--muted); margin-bottom: 2px; }
  .txt { white-space: pre-wrap; overflow-wrap: anywhere; }
  .imgs { display: flex; flex-wrap: wrap; gap: 4px; margin: 4px 0; }
  .im { position: relative; background: var(--sel); border-radius: 10px; overflow: hidden; }
  .im img, .im canvas { display: block; width: 100%; height: 100%; object-fit: cover; }
  .im .play { position: absolute; right: 6px; bottom: 6px; background: rgba(0,0,0,.55); color: #fff;
    font-size: 11px; border-radius: 8px; padding: 2px 6px; }
  .rx { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  .rx span { font-size: .85em; background: var(--bg); border-radius: 10px; padding: 1px 7px; }
  .rx span.mine { outline: 1.5px solid var(--fg); }
  #drafts { display: flex; gap: 6px; padding: 0 8px; }
  #drafts img { width: 56px; height: 56px; object-fit: cover; border-radius: 8px; }
  form { display: flex; gap: 6px; padding: 8px; border-top: 1px solid var(--sel); align-items: flex-end; }
  .box { flex: 1; min-height: 20px; max-height: 120px; overflow-y: auto; border: 0; border-radius: 16px;
    padding: 8px 14px; background: var(--el); color: var(--fg); font: inherit; outline: none; box-sizing: border-box; }
  textarea.box { resize: none; }
  .box:empty:before { content: attr(data-ph); color: var(--muted); }
  button { border: 0; border-radius: 16px; padding: 8px 12px; background: var(--sel); color: var(--fg); font: inherit; }
</style></head>
<body>
<div id="list"></div>
<div id="drafts"></div>
<form id="f">
  <button type="button" id="pick" aria-label="Add photos">＋</button>
  <div id="ce" class="box" contenteditable="true" data-ph="Message (rich box)"></div>
  <textarea id="ta" class="box" rows="1" placeholder="Message (plain box)" style="display:none"></textarea>
  <button type="submit" id="send">Send</button>
</form>
<script>
(function () {
  var list = document.getElementById('list'), drafts = document.getElementById('drafts');
  var ce = document.getElementById('ce'), ta = document.getElementById('ta');
  var me = '', reduceMotion = false, box = ce, seq = 0, waiting = {}, asked = {}, cache = {};
  function post(m) { window.ReactNativeWebView.postMessage(JSON.stringify(m)); }
  function log(s) { post({ t: 'log', s: s }); }
  function call(m) { return new Promise(function (r) { var id = ++seq; waiting[id] = r; m.id = id; post(m); }); }

  // Images: the page never fetches; it asks the host by message URI and CID,
  // and gets a data URL back. Asked once each, when the image nears the screen.
  var seen = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      if (!e.isIntersecting) return;
      var el = e.target, key = el.dataset.cid;
      seen.unobserve(el);
      if (cache[key]) return draw(el, cache[key]);
      if (asked[key]) return;
      asked[key] = performance.now();
      post({ t: 'image', uri: el.dataset.uri, cid: key });
    });
  }, { root: list, rootMargin: '600px 0px' });
  function draw(el, src) {
    var gif = el.dataset.mime === 'image/gif';
    var img = new Image();
    img.onload = function () {
      el.textContent = '';
      if (gif && reduceMotion) {
        // Under Reduce Motion: the first frame, still; tap to play (S3 case 1).
        var c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext('2d').drawImage(img, 0, 0); el.appendChild(c);
        var p = document.createElement('span'); p.className = 'play'; p.textContent = 'GIF'; el.appendChild(p);
      } else el.appendChild(img);
    };
    img.src = src;
  }

  function bubble(r) {
    var b = document.createElement('div');
    b.className = 'b' + (r.mine ? ' me' : '') + (r.pending ? ' pending' : '');
    b.dataset.uri = r.uri;
    var meta = document.createElement('div'); meta.className = 'meta';
    meta.textContent = (r.mine ? 'You' : r.name) + ' · ' + r.when + (r.pending ? ' · ' + r.pending : '');
    b.appendChild(meta);
    if (r.images && r.images.length) {
      var wrap = document.createElement('div'); wrap.className = 'imgs';
      var w = r.images.length === 1 ? 220 : 108;
      r.images.forEach(function (im, i) {
        var el = document.createElement('div'); el.className = 'im';
        // Sized from the aspect ratio before it loads, so the list doesn't jump.
        var ar = im.aspectRatio ? im.aspectRatio.height / im.aspectRatio.width : 1;
        el.style.width = w + 'px'; el.style.height = Math.round(Math.min(w * ar, 320)) + 'px';
        el.dataset.uri = r.uri; el.dataset.cid = im.cid; el.dataset.mime = im.mimeType || ''; el.dataset.i = i;
        if (im.local) draw(el, im.local); else if (cache[im.cid]) draw(el, cache[im.cid]); else seen.observe(el);
        el.addEventListener('click', function (ev) { ev.stopPropagation(); post({ t: 'open', uri: r.uri, index: i }); });
        wrap.appendChild(el);
      });
      b.appendChild(wrap);
    }
    if (r.text) { var t = document.createElement('div'); t.className = 'txt'; t.textContent = r.text; b.appendChild(t); }
    if (r.reactions && r.reactions.length) {
      var rx = document.createElement('div'); rx.className = 'rx';
      r.reactions.forEach(function (x) {
        var s = document.createElement('span'); if (x.mine) s.className = 'mine';
        s.textContent = x.emoji + ' ' + x.count;
        s.addEventListener('click', function (ev) { ev.stopPropagation(); post({ t: 'react', uri: r.uri, emoji: x.emoji }); });
        rx.appendChild(s);
      });
      b.appendChild(rx);
    }
    // Long-press: the host's sheet (reactions, report, block...).
    var timer = null;
    b.addEventListener('touchstart', function () { timer = setTimeout(function () { timer = null; post({ t: 'menu', uri: r.uri }); }, 450); }, { passive: true });
    ['touchend', 'touchmove', 'touchcancel'].forEach(function (k) { b.addEventListener(k, function () { if (timer) clearTimeout(timer); timer = null; }, { passive: true }); });
    return b;
  }

  // Rows arrive newest first; redrawn whole (enough for the spike), keeping
  // the scroll offset from the bottom so a reaction doesn't move the list.
  function rows(rs) {
    var fromBottom = list.scrollTop;
    var frag = document.createDocumentFragment();
    rs.forEach(function (r) { frag.appendChild(bubble(r)); });
    list.replaceChildren(frag);
    list.scrollTop = fromBottom;
  }
  // Frame timing while scrolling (as in S1): frames over 34 ms, reported
  // once the list has been still for a second.
  var frames = 0, slow = 0, worst = 0, last = 0, still = null, watching = false;
  function tick(t) {
    if (last) { var d = t - last; frames++; if (d > 34) slow++; if (d > worst) worst = d; }
    last = t; if (watching) requestAnimationFrame(tick);
  }
  list.addEventListener('scroll', function () {
    if (!watching) { watching = true; last = 0; requestAnimationFrame(tick); }
    clearTimeout(still);
    still = setTimeout(function () {
      watching = false;
      post({ t: 'timing', what: 'scroll', frames: frames, slow: slow, worstMs: Math.round(worst), images: document.querySelectorAll('.im img, .im canvas').length });
      frames = slow = worst = 0;
    }, 1000);
  }, { passive: true });
  list.addEventListener('scroll', function () {
    if (list.scrollHeight + list.scrollTop - list.clientHeight < 300) post({ t: 'older' });
  });

  // The composer. Which events a keyboard GIF or a paste brings is the
  // question (S3 case 2), so everything is logged.
  function filesOf(dt) { var out = []; if (!dt) return out; for (var i = 0; i < (dt.files || []).length; i++) out.push(dt.files[i]);
    if (!out.length && dt.items) for (var j = 0; j < dt.items.length; j++) { var it = dt.items[j]; if (it.kind === 'file') { var f = it.getAsFile(); if (f) out.push(f); } }
    return out; }
  function describe(dt) { if (!dt) return 'no dataTransfer'; var ts = []; try { ts = Array.prototype.slice.call(dt.types || []); } catch (e) {}
    return 'types=' + ts.join(',') + ' files=' + filesOf(dt).map(function (f) { return f.type + ':' + f.size; }).join(','); }
  function attachFiles(files, how) {
    files.forEach(function (f) {
      var rd = new FileReader();
      rd.onload = function () { post({ t: 'attach', how: how, mime: f.type, size: f.size, dataUrl: rd.result }); };
      rd.readAsDataURL(f);
    });
  }
  [ce, ta].forEach(function (el) {
    el.addEventListener('paste', function (e) {
      var fs = filesOf(e.clipboardData); log('paste on ' + el.id + ': ' + describe(e.clipboardData));
      if (fs.length) { e.preventDefault(); attachFiles(fs, 'paste'); }
    });
    el.addEventListener('beforeinput', function (e) {
      var fs = filesOf(e.dataTransfer);
      log('beforeinput on ' + el.id + ': ' + e.inputType + ' data=' + JSON.stringify(e.data) + ' ' + describe(e.dataTransfer));
      if (fs.length) { e.preventDefault(); attachFiles(fs, 'beforeinput ' + e.inputType); }
    });
    el.addEventListener('drop', function (e) {
      var fs = filesOf(e.dataTransfer); log('drop on ' + el.id + ': ' + describe(e.dataTransfer));
      if (fs.length) { e.preventDefault(); attachFiles(fs, 'drop'); }
    });
  });
  // An image keyboard may put an <img> straight into a contenteditable.
  new MutationObserver(function () {
    var imgs = ce.querySelectorAll('img');
    if (!imgs.length) return;
    imgs.forEach(function (im) {
      log('img landed in the rich box: ' + String(im.src).slice(0, 60));
      var src = im.src; im.remove();
      if (/^data:/.test(src)) post({ t: 'attach', how: 'img in contenteditable', mime: src.slice(5, src.indexOf(';')), size: src.length, dataUrl: src });
      else if (/^blob:/.test(src)) fetch(src).then(function (r) { return r.blob(); }).then(function (b) { attachFiles([new File([b], 'k', { type: b.type })], 'img blob in contenteditable'); });
      else log('img src not readable here: ' + src.slice(0, 40));
    });
  }).observe(ce, { childList: true, subtree: true });

  document.getElementById('pick').addEventListener('click', function () { post({ t: 'pick' }); });
  document.getElementById('f').addEventListener('submit', function (e) {
    e.preventDefault();
    var text = box === ce ? ce.innerText.trim() : ta.value.trim();
    post({ t: 'send', text: text });
    ce.textContent = ''; ta.value = '';
  });
  ta.addEventListener('input', function () { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; });

  window.__host = function (m) {
    if (m.t === 'init') {
      var s = document.documentElement.style;
      Object.keys(m.theme).forEach(function (k) { s.setProperty('--' + k, m.theme[k]); });
      s.setProperty('--fs', (16 * m.fontScale) + 'px');
      me = m.me; reduceMotion = !!m.reduceMotion;
      if (m.box === 'plain') { ce.style.display = 'none'; ta.style.display = ''; box = ta; }
      if (m.composer === 'native') { document.getElementById('f').style.display = 'none'; drafts.style.display = 'none'; }
      return;
    }
    if (m.t === 'rows') return rows(m.rows);
    if (m.t === 'motion') {
      reduceMotion = !!m.reduceMotion;
      document.querySelectorAll('.im[data-mime="image/gif"]').forEach(function (el) { if (cache[el.dataset.cid]) draw(el, cache[el.dataset.cid]); });
      return;
    }
    if (m.t === 'image') {
      var ms = asked[m.cid] ? Math.round(performance.now() - asked[m.cid]) : -1;
      if (m.error) { log('image failed ' + m.cid.slice(-8) + ': ' + m.error); return; }
      cache[m.cid] = m.dataUrl;
      var drawnAt = performance.now();
      document.querySelectorAll('.im[data-cid="' + m.cid + '"]').forEach(function (el) { draw(el, m.dataUrl); });
      requestAnimationFrame(function () { requestAnimationFrame(function () {
        post({ t: 'timing', what: 'image', cid: m.cid, kb: Math.round(m.dataUrl.length * 0.75 / 1024), askToDrawnMs: ms, drawMs: Math.round(performance.now() - drawnAt) });
      }); });
      return;
    }
    if (m.t === 'attached') {
      drafts.replaceChildren();
      (m.previews || []).forEach(function (p) { var i = new Image(); i.src = p; drafts.appendChild(i); });
      return;
    }
    if (m.t === 'reply' && waiting[m.id]) { waiting[m.id](m); delete waiting[m.id]; }
  };
  post({ t: 'ready' });
})();
</script>
</body></html>`;
