/**
 * Lightweight preview-only inspection bridge injected into isolated Artboard HTML
 * served over 127.0.0.1. Stripped completely during clean code exports.
 */
export function buildPreviewBridgeScript(artboardId: string): string {
  const safeId = JSON.stringify(artboardId)
  return `<script data-fly-bridge="true">
(function () {
  var ARTBOARD_ID = ${safeId};
  var mode = 'design';
  var selectedEl = null;

  var parentOrigin = '*';
  try {
    if (document.referrer && /^https?:\\/\\//i.test(document.referrer)) {
      parentOrigin = new URL(document.referrer).origin;
    }
  } catch (err) {
    parentOrigin = '*';
  }

  var style = document.createElement('style');
  style.setAttribute('data-fly-bridge-style', 'true');
  style.textContent = [
    'html[data-fly-mode="design"] [data-fly-loc] { cursor: pointer !important; transition: outline-color 80ms ease; }',
    'html[data-fly-mode="design"] [data-fly-loc]:hover { outline: 1px dashed #3B82F6 !important; outline-offset: 2px; }',
    'html[data-fly-mode="design"] [data-fly-loc].fly-bridge-selected { outline: 1.5px solid #2563EB !important; outline-offset: 2px; }'
  ].join('\\n');
  document.head.appendChild(style);
  document.documentElement.setAttribute('data-fly-mode', mode);

  function post(payload) {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(payload, parentOrigin);
    }
  }

  function rgbToHex(rgb) {
    if (!rgb || rgb === 'transparent' || rgb === 'rgba(0, 0, 0, 0)') return 'transparent';
    var m = rgb.match(/\\d+/g);
    if (!m || m.length < 3) return '#000000';
    return '#' + m.slice(0, 3).map(function (x) {
      return Number(x).toString(16).padStart(2, '0');
    }).join('').toUpperCase();
  }

  function clearSelected() {
    if (selectedEl) {
      selectedEl.classList.remove('fly-bridge-selected');
      selectedEl = null;
    }
  }

  function emitSelection(el) {
    if (!el) return;
    clearSelected();
    selectedEl = el;
    el.classList.add('fly-bridge-selected');

    var textNode = el.querySelector('.editable-text') || el;
    var cs = window.getComputedStyle(el);
    var r = el.getBoundingClientRect();
    var locEndAttr = el.getAttribute('data-fly-loc-end') || '';
    var endLineParsed = parseInt(locEndAttr.split(':')[0] || '', 10);
    var textDynamic = el.getAttribute('data-fly-text-dynamic') === 'true' || el.getAttribute('data-el-kind') === 'dynamic';
    var classDynamic = el.getAttribute('data-fly-class-dynamic') === 'true';
    var srcDynamic = el.getAttribute('data-fly-src-dynamic') === 'true';
    var inLoop = el.getAttribute('data-fly-loop') === 'true';
    var textExpr = el.getAttribute('data-fly-expr') || el.getAttribute('data-expr') || undefined;
    var classExpr = el.getAttribute('data-fly-class-expr') || undefined;
    var explicitKind = el.getAttribute('data-el-kind');
    var tagLower = el.tagName.toLowerCase();
    var resolvedKind = explicitKind || (textDynamic ? 'dynamic' : tagLower === 'button' ? 'button' : 'text');
    var rawClassName = typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '');
    var cleanClassName = rawClassName.replace(/\\bfly-bridge-selected\\b/g, '').trim();
    post({
      type: 'FLY_ELEMENT_SELECTED',
      element: {
        artboardId: ARTBOARD_ID,
        loc: el.getAttribute('data-fly-loc') || 'index.html:1:1',
        endLine: isFinite(endLineParsed) && endLineParsed > 0 ? endLineParsed : undefined,
        kind: resolvedKind,
        expr: textExpr,
        textDynamic: textDynamic,
        classDynamic: classDynamic,
        srcDynamic: srcDynamic,
        inLoop: inLoop,
        textExpr: textExpr,
        classExpr: classExpr,
        computed: {
          text: (textNode.textContent || '').trim(),
          color: rgbToHex(cs.color),
          backgroundColor: rgbToHex(cs.backgroundColor),
          fontSize: Math.round(parseFloat(cs.fontSize) || 13),
          fontFamily: cs.fontFamily || '',
          fontWeight: String(cs.fontWeight || '400'),
          borderRadius: Math.round(parseFloat(cs.borderRadius) || 0),
          paddingTop: Math.round(parseFloat(cs.paddingTop) || 0),
          paddingRight: Math.round(parseFloat(cs.paddingRight) || 0),
          paddingBottom: Math.round(parseFloat(cs.paddingBottom) || 0),
          paddingLeft: Math.round(parseFloat(cs.paddingLeft) || 0),
          marginTop: Math.round(parseFloat(cs.marginTop) || 0),
          marginRight: Math.round(parseFloat(cs.marginRight) || 0),
          marginBottom: Math.round(parseFloat(cs.marginBottom) || 0),
          marginLeft: Math.round(parseFloat(cs.marginLeft) || 0),
          boxShadow: cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow : 'none',
          borderWidth: Math.round(parseFloat(cs.borderTopWidth) || 0),
          borderColor: rgbToHex(cs.borderTopColor),
          imageSrc: tagLower === 'img' ? (el.getAttribute('src') || '') : undefined,
          className: cleanClassName,
          tagName: tagLower
        },
        rect: {
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height
        }
      }
    });
  }

  document.addEventListener('pointerenter', function () {
    post({ type: 'FLY_IFRAME_POINTER_ENTER', artboardId: ARTBOARD_ID });
  });

  document.addEventListener('click', function (e) {
    if (mode !== 'design') return;
    if (e.target && e.target.closest && e.target.closest('[data-fly-interactive="true"]')) return;
    var target = e.target && e.target.closest ? e.target.closest('[data-fly-loc]') : null;
    e.preventDefault();
    e.stopPropagation();
    if (target) {
      emitSelection(target);
    } else {
      clearSelected();
      post({ type: 'FLY_DESELECT', artboardId: ARTBOARD_ID });
    }
  }, true);

  document.addEventListener('wheel', function (e) {
    if (mode !== 'design') return;
    e.preventDefault();
    post({
      type: 'FLY_WHEEL',
      artboardId: ARTBOARD_ID,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      clientX: e.clientX,
      clientY: e.clientY
    });
  }, { passive: false });

  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      if (mode === 'interact') {
        post({ type: 'FLY_EXIT_INTERACT', artboardId: ARTBOARD_ID });
      } else {
        clearSelected();
        post({
          type: 'FLY_SHORTCUT',
          key: 'Escape',
          code: 'Escape',
          metaKey: false,
          ctrlKey: false,
          shiftKey: false
        });
      }
      return;
    }
    if (e.code === 'Space' && mode === 'design') {
      e.preventDefault();
      post({ type: 'FLY_SPACE_KEY', pressed: true });
      return;
    }
    if ((e.metaKey || e.ctrlKey) && ['1', '2', '3', '0', '[', ']', 'k', 'K', 'e', 'E', 'z', 'Z', 'y', 'Y'].includes(e.key)) {
      e.preventDefault();
      post({
        type: 'FLY_SHORTCUT',
        key: e.key,
        code: e.code,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey
      });
    }
  });

  window.addEventListener('keyup', function (e) {
    if (e.code === 'Space') {
      post({ type: 'FLY_SPACE_KEY', pressed: false });
    }
  });

  window.addEventListener('blur', function () {
    post({ type: 'FLY_SPACE_KEY', pressed: false });
  });

  window.addEventListener('message', function (e) {
    if (e.source !== window.parent) return;
    var msg = e.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'FLY_SET_MODE') {
      mode = msg.mode === 'interact' ? 'interact' : 'design';
      document.documentElement.setAttribute('data-fly-mode', mode);
      if (mode === 'interact') clearSelected();
    } else if (msg.type === 'FLY_APPLY_TOKENS' && msg.tokens) {
      var root = document.documentElement;
      var t = msg.tokens;
      var c = t.colors || {};
      var typo = t.typography || {};
      var rad = t.radiusTokens || {};
      var sh = t.shadows || {};
      var accent = c.accent || t.accent;
      if (accent) root.style.setProperty('--proj-accent', accent);
      if (c.background) root.style.setProperty('--proj-bg', c.background);
      if (c.surface) root.style.setProperty('--proj-surface', c.surface);
      if (c.text) root.style.setProperty('--proj-text', c.text);
      if (c.muted) root.style.setProperty('--proj-muted', c.muted);
      if (c.border) root.style.setProperty('--proj-border', c.border);
      var font = typo.fontFamily || t.fontFamily;
      if (font) root.style.setProperty('--proj-font', font);
      if (typo.headingFamily) root.style.setProperty('--proj-font-heading', typo.headingFamily);
      if (typeof typo.baseSizePx === 'number') root.style.setProperty('--proj-font-size-base', typo.baseSizePx + 'px');
      var mdRadius = typeof rad.mdPx === 'number' ? rad.mdPx : t.radius;
      if (typeof mdRadius === 'number') {
        root.style.setProperty('--proj-radius', mdRadius + 'px');
        root.style.setProperty('--proj-radius-md', mdRadius + 'px');
      }
      if (typeof rad.smPx === 'number') root.style.setProperty('--proj-radius-sm', rad.smPx + 'px');
      if (typeof rad.lgPx === 'number') root.style.setProperty('--proj-radius-lg', rad.lgPx + 'px');
      if (sh.card) root.style.setProperty('--proj-shadow-card', sh.card);
      if (sh.elevated) root.style.setProperty('--proj-shadow-elevated', sh.elevated);
    } else if (msg.type === 'FLY_PATCH_ELEMENT' && msg.loc && msg.patch) {
      var el = document.querySelector('[data-fly-loc="' + CSS.escape(msg.loc) + '"]');
      if (!el) return;
      if (typeof msg.patch.text === 'string' && el.getAttribute('data-el-kind') !== 'dynamic' && el.getAttribute('data-fly-text-dynamic') !== 'true') {
        var tn = el.querySelector('.editable-text') || el;
        tn.textContent = msg.patch.text;
      }
      if (msg.patch.color) el.style.color = msg.patch.color;
      if (msg.patch.backgroundColor) el.style.backgroundColor = msg.patch.backgroundColor;
      if (typeof msg.patch.fontSize === 'number') el.style.fontSize = msg.patch.fontSize + 'px';
      if (typeof msg.patch.borderRadius === 'number') el.style.borderRadius = msg.patch.borderRadius + 'px';
      if (typeof msg.patch.padding === 'number') el.style.padding = msg.patch.padding + 'px';
    } else if (msg.type === 'FLY_CLEAR_SELECTION') {
      clearSelected();
    } else if (msg.type === 'FLY_SELECT_LOC' && msg.loc) {
      var target = document.querySelector('[data-fly-loc="' + CSS.escape(msg.loc) + '"]');
      if (target) emitSelection(target);
    }
  });

  post({ type: 'FLY_IFRAME_READY', artboardId: ARTBOARD_ID, loadedAt: Date.now() });
})();
</script>`
}

export function injectPreviewBridge(html: string, artboardId: string): string {
  const bridge = buildPreviewBridgeScript(artboardId)
  if (html.includes('</body>')) {
    return html.replace('</body>', () => `${bridge}\n</body>`)
  }
  return `${html}\n${bridge}`
}
