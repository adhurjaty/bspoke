// The viewer host's first script, before any viewer code (M10 S2; used by
// every viewer since M11). On Android, WebRTC can't be stripped from an
// iframe's initial empty document (no document-start script runs there), so
// this stops the viewer making frames at all; then the main frame is the only
// realm, and stripping WebRTC there is enough. Needs the CSP to add
//   require-trusted-types-for 'script'; trusted-types default
// so every HTML string the page parses goes through the default policy here.
//
// Three ways a frame can come into being, each closed:
// 1. Parsing an HTML string (innerHTML, document.write, DOMParser, ...):
//    the Trusted Types default policy refuses frame-making tags.
// 2. Creating the element (createElement, createElementNS, constructors,
//    customized built-ins, XSLT): replaced or removed.
// 3. Inserting a node made elsewhere (a fetched or parsed document): every
//    insertion method refuses a node that is or holds a frame element.
// Re-run the S2 suite (sandbox-spike) whenever the WebView or iOS updates.
export const LOCKDOWN = String.raw`(function () {
  'use strict';
  var W = window, apply = Reflect.apply, defineProperty = Object.defineProperty,
      getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor, getOwnPropertyNames = Object.getOwnPropertyNames,
      test = RegExp.prototype.test, toLowerCase = String.prototype.toLowerCase, lastIndexOf = String.prototype.lastIndexOf,
      slice = String.prototype.slice, Str = String, Err = TypeError;
  function lock(obj, key, value) { try { defineProperty(obj, key, { value: value, writable: false, configurable: false }); } catch (e) {} }

  // WebRTC, gone from the one realm there will be.
  apply(Array.prototype.forEach, getOwnPropertyNames(W), [function (k) { if (apply(test, /^(webkit)?RTC/, [k])) lock(W, k, undefined); }]);

  var FRAME_NAMES = { iframe: 1, frame: 1, frameset: 1, object: 1, embed: 1, portal: 1, fencedframe: 1 };
  // A frame-making start tag, also with a namespace prefix (XML parsing).
  var FRAME_TAG = /<[a-z0-9_.:-]*?(iframe|frame|frameset|object|embed|portal|fencedframe)[\s/>]/i;
  var SELECTOR = 'iframe,frame,frameset,object,embed,portal,fencedframe';

  // 1. Every HTML (and script) string goes through this.
  if (W.trustedTypes) {
    W.trustedTypes.createPolicy('default', {
      createHTML: function (s) { s = Str(s); if (apply(test, FRAME_TAG, [s + ' '])) throw new Err('bspoke: viewers cannot make frames'); return s; },
      createScript: function (s) { return s; },
      createScriptURL: function (s) { return s; },
    });
  }

  // 2. Creating frame elements.
  // Takes a name already converted to a string once (so a toString that
  // answers differently the second time can't slip past).
  function nameOf(n) {
    n = apply(toLowerCase, n, []);
    var i = apply(lastIndexOf, n, [':']);
    return i >= 0 ? apply(slice, n, [i + 1]) : n;
  }
  var createElement = Document.prototype.createElement, createElementNS = Document.prototype.createElementNS;
  lock(Document.prototype, 'createElement', function (name, opts) {
    name = Str(name);
    if (FRAME_NAMES[nameOf(name)]) throw new Err('bspoke: viewers cannot make frames');
    return apply(createElement, this, [name, opts]);
  });
  lock(Document.prototype, 'createElementNS', function (ns, name, opts) {
    name = Str(name);
    if (FRAME_NAMES[nameOf(name)]) throw new Err('bspoke: viewers cannot make frames');
    return apply(createElementNS, this, [ns, name, opts]);
  });
  ['HTMLIFrameElement', 'HTMLFrameElement', 'HTMLFrameSetElement', 'HTMLObjectElement', 'HTMLEmbedElement',
   'HTMLPortalElement', 'HTMLFencedFrameElement', 'XSLTProcessor'].forEach(function (k) { lock(W, k, undefined); });
  lock(W, 'open', function () { return null; });

  // 3. Inserting a node that is or holds a frame element.
  var localName = getOwnPropertyDescriptor(Element.prototype, 'localName').get;
  var nodeType = getOwnPropertyDescriptor(Node.prototype, 'nodeType').get;
  var qsElement = Element.prototype.querySelector, qsFragment = DocumentFragment.prototype.querySelector;
  function holdsFrame(n) {
    if (n === null || typeof n !== 'object') return false;
    var t; try { t = apply(nodeType, n, []); } catch (e) { return false; }
    if (t === 1) return !!FRAME_NAMES[apply(localName, n, [])] || apply(qsElement, n, [SELECTOR]) !== null;
    if (t === 11) return apply(qsFragment, n, [SELECTOR]) !== null;
    return false;
  }
  function guard(proto, key) {
    var d = proto && getOwnPropertyDescriptor(proto, key);
    if (!d || typeof d.value !== 'function') return;
    var orig = d.value;
    lock(proto, key, function () {
      for (var i = 0; i < arguments.length; i++) if (holdsFrame(arguments[i])) throw new Err('bspoke: viewers cannot insert frames');
      return apply(orig, this, arguments);
    });
  }
  [[Node.prototype, ['appendChild', 'insertBefore', 'replaceChild']],
   [Element.prototype, ['append', 'prepend', 'after', 'before', 'replaceWith', 'replaceChildren', 'insertAdjacentElement', 'moveBefore']],
   [CharacterData.prototype, ['after', 'before', 'replaceWith']],
   [DocumentType.prototype, ['after', 'before', 'replaceWith']],
   [Document.prototype, ['append', 'prepend', 'replaceChildren', 'importNode', 'adoptNode']],
   [DocumentFragment.prototype, ['append', 'prepend', 'replaceChildren', 'moveBefore']],
   [Range.prototype, ['insertNode', 'surroundContents']],
  ].forEach(function (p) { p[1].forEach(function (k) { guard(p[0], k); }); });
  var body = getOwnPropertyDescriptor(Document.prototype, 'body');
  if (body && body.set) {
    var setBody = body.set;
    defineProperty(Document.prototype, 'body', { get: body.get, configurable: false, set: function (v) {
      if (holdsFrame(v)) throw new Err('bspoke: viewers cannot insert frames');
      apply(setBody, this, [v]);
    } });
  }
  // execCommand('insertHTML') may not be a Trusted Types sink everywhere.
  var execCommand = Document.prototype.execCommand;
  lock(Document.prototype, 'execCommand', function (cmd, ui, value) {
    cmd = Str(cmd); value = value === undefined ? value : Str(value);
    if (apply(test, /inserthtml/i, [cmd]) && apply(test, FRAME_TAG, [value + ' '])) return false;
    return apply(execCommand, this, [cmd, ui, value]);
  });
})();`;
