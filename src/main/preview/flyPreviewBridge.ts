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
  var applyingOptimistic = false;
  var pendingOptimistic = null;
  var pendingHmrRebind = null;
  var hmrFallbackTimer = null;

  var SHADOW_PRESETS = {
    none: 'none',
    sm: '0 1px 2px 0 rgba(0, 0, 0, 0.05)',
    md: '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1)',
    lg: '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1)'
  };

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

  function restoreOptimisticInlineStyle() {
    if (!pendingOptimistic || !pendingOptimistic.el) {
      pendingOptimistic = null;
      return;
    }
    var tracked = pendingOptimistic;
    pendingOptimistic = null;
    applyingOptimistic = true;
    try {
      if (tracked.hadStyleAttr && tracked.originalStyleAttr !== null) {
        tracked.el.setAttribute('style', tracked.originalStyleAttr);
      } else {
        tracked.el.removeAttribute('style');
      }
    } finally {
      applyingOptimistic = false;
    }
  }

  function finishHmrRebind() {
    if (hmrFallbackTimer) {
      clearTimeout(hmrFallbackTimer);
      hmrFallbackTimer = null;
    }
    var rebind = pendingHmrRebind;
    pendingHmrRebind = null;
    restoreOptimisticInlineStyle();
    if (!rebind) return;
    var target =
      document.querySelector('[data-fly-loc="' + CSS.escape(rebind.nextLoc) + '"]') ||
      document.querySelector('[data-fly-loc="' + CSS.escape(rebind.prevLoc) + '"]');
    if (target) {
      emitSelection(target);
    }
  }

  if (typeof MutationObserver !== 'undefined' && document.body) {
    var hmrObserver = new MutationObserver(function () {
      if (applyingOptimistic || !pendingHmrRebind) return;
      if (hmrFallbackTimer) {
        clearTimeout(hmrFallbackTimer);
      }
      hmrFallbackTimer = setTimeout(finishHmrRebind, 16);
    });
    hmrObserver.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'data-fly-loc', 'src']
    });
  }

  function applyBoxSpacingInline(el, prop, value) {
    if (typeof value === 'number') {
      el.style[prop] = value + 'px';
    } else if (value && typeof value === 'object') {
      if (typeof value.top === 'number') el.style[prop + 'Top'] = value.top + 'px';
      if (typeof value.right === 'number') el.style[prop + 'Right'] = value.right + 'px';
      if (typeof value.bottom === 'number') el.style[prop + 'Bottom'] = value.bottom + 'px';
      if (typeof value.left === 'number') el.style[prop + 'Left'] = value.left + 'px';
    }
  }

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
      if (msg.tokens.accent) root.style.setProperty('--proj-accent', msg.tokens.accent);
      if (typeof msg.tokens.radius === 'number') root.style.setProperty('--proj-radius', msg.tokens.radius + 'px');
      if (msg.tokens.fontFamily) root.style.setProperty('--proj-font', msg.tokens.fontFamily);
    } else if (msg.type === 'FLY_PATCH_ELEMENT' && msg.loc && msg.patch) {
      var el = document.querySelector('[data-fly-loc="' + CSS.escape(msg.loc) + '"]');
      if (!el) return;
      if (!pendingOptimistic || pendingOptimistic.el !== el) {
        pendingOptimistic = {
          el: el,
          loc: msg.loc,
          hadStyleAttr: el.hasAttribute('style'),
          originalStyleAttr: el.getAttribute('style')
        };
      }
      applyingOptimistic = true;
      try {
        if (typeof msg.patch.text === 'string' && el.getAttribute('data-el-kind') !== 'dynamic' && el.getAttribute('data-fly-text-dynamic') !== 'true') {
          var tn = el.querySelector('.editable-text') || el;
          tn.textContent = msg.patch.text;
        }
        if (msg.patch.color) el.style.color = msg.patch.color;
        if (msg.patch.backgroundColor) el.style.backgroundColor = msg.patch.backgroundColor;
        if (msg.patch.fontFamily) el.style.fontFamily = msg.patch.fontFamily;
        if (msg.patch.fontWeight !== undefined) el.style.fontWeight = String(msg.patch.fontWeight);
        if (typeof msg.patch.fontSize === 'number') el.style.fontSize = msg.patch.fontSize + 'px';
        if (typeof msg.patch.borderRadius === 'number') el.style.borderRadius = msg.patch.borderRadius + 'px';
        if (msg.patch.padding !== undefined) applyBoxSpacingInline(el, 'padding', msg.patch.padding);
        if (msg.patch.margin !== undefined) applyBoxSpacingInline(el, 'margin', msg.patch.margin);
        if (msg.patch.boxShadow !== undefined) {
          el.style.boxShadow = SHADOW_PRESETS[msg.patch.boxShadow] || msg.patch.boxShadow;
        }
        if (typeof msg.patch.borderWidth === 'number') {
          el.style.borderWidth = msg.patch.borderWidth + 'px';
          if (msg.patch.borderWidth > 0 && (!el.style.borderStyle || el.style.borderStyle === 'none')) {
            el.style.borderStyle = 'solid';
          } else if (msg.patch.borderWidth === 0) {
            el.style.borderStyle = 'none';
          }
        }
        if (msg.patch.borderColor) {
          el.style.borderColor = msg.patch.borderColor;
          if ((!el.style.borderStyle || el.style.borderStyle === 'none') && parseFloat(window.getComputedStyle(el).borderTopWidth || '0') > 0) {
            el.style.borderStyle = 'solid';
          }
        }
        if (typeof msg.patch.imageSrc === 'string' && el.tagName.toLowerCase() === 'img' && el.getAttribute('data-fly-src-dynamic') !== 'true') {
          el.setAttribute('src', msg.patch.imageSrc);
        }
      } finally {
        applyingOptimistic = false;
      }
    } else if (msg.type === 'FLY_PATCH_COMMITTED') {
      var nextLoc = msg.nextLoc || msg.prevLoc;
      if (msg.artifactTier === 'app-runtime' || msg.hmrExpected) {
        pendingHmrRebind = { prevLoc: msg.prevLoc, nextLoc: nextLoc };
        if (hmrFallbackTimer) clearTimeout(hmrFallbackTimer);
        hmrFallbackTimer = setTimeout(finishHmrRebind, 350);
      } else {
        pendingOptimistic = null;
        if (nextLoc && selectedEl && selectedEl.getAttribute('data-fly-loc') !== nextLoc) {
          var rebound = document.querySelector('[data-fly-loc="' + CSS.escape(nextLoc) + '"]');
          if (rebound) emitSelection(rebound);
        }
      }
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
