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
  var toolMode = 'select';
  var selectedEl = null;
  var marqueeSelectedEls = [];
  var marqueeState = null;
  var marqueeBox = null;
  var suppressNextClick = false;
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
    var ancestors = window.location && window.location.ancestorOrigins;
    if (ancestors && ancestors.length > 0) {
      var topOrigin = ancestors[0];
      if (topOrigin && /^https?:\\/\\//i.test(topOrigin)) {
        parentOrigin = topOrigin;
      } else {
        parentOrigin = '*';
      }
    } else if (document.referrer && /^https?:\\/\\//i.test(document.referrer)) {
      var refOrigin = new URL(document.referrer).origin;
      var curOrigin = window.location && window.location.origin ? window.location.origin : '';
      if (!curOrigin || refOrigin !== curOrigin) {
        parentOrigin = refOrigin;
      }
    }
  } catch (err) {
    parentOrigin = '*';
  }

  var style = document.createElement('style');
  style.setAttribute('data-fly-bridge-style', 'true');
  style.textContent = [
    'html[data-fly-mode="design"] [data-fly-loc] { cursor: pointer !important; transition: outline-color 80ms ease; }',
    'html[data-fly-mode="design"][data-fly-tool="marquee"], html[data-fly-mode="design"][data-fly-tool="marquee"] * { cursor: crosshair !important; user-select: none !important; }',
    'html[data-fly-mode="design"] [data-fly-loc]:hover { outline: 1px dashed #3B82F6 !important; outline-offset: 2px; }',
    'html[data-fly-mode="design"] [data-fly-loc].fly-bridge-selected { outline: 1.5px solid #2563EB !important; outline-offset: 2px; }'
  ].join('\\n');
  document.head.appendChild(style);
  document.documentElement.setAttribute('data-fly-mode', mode);
  document.documentElement.setAttribute('data-fly-tool', toolMode);

  function post(payload) {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(payload, parentOrigin);
    }
  }

  var lastReportedErrorKey = '';
  var lastReportedErrorAt = 0;

  function isZhUi() {
    var docLang = ((document.documentElement && document.documentElement.getAttribute('lang')) || '').trim();
    if (docLang) {
      return /^zh/i.test(docLang);
    }
    var navLang = (window.navigator && window.navigator.language) || '';
    return /^zh/i.test(navLang);
  }

  function normalizeArtboardSourceFile(rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return undefined;
    var cleaned = rawPath.split('?')[0].split('#')[0].trim();
    if (!cleaned) return undefined;
    var abMatch = /\\/artboard\\/[^/]+\\/[^/]+\\/(.+)$/.exec(cleaned);
    if (abMatch && abMatch[1]) return abMatch[1].replace(/^\\/+/, '');
    var fsMatch = /\\/@fs\\/.*?(?:artboards\\/[^/]+\\/|\\/)(src\\/.+|index\\.html|index\\.css|App\\.[jt]sx?|main\\.[jt]sx?)$/i.exec(cleaned);
    if (fsMatch && fsMatch[1]) return fsMatch[1];
    var srcMatch = /(?:^|[\\/\\\\])(src\\/[a-zA-Z0-9_./-]+\\.[a-zA-Z0-9]+|index\\.html|index\\.css|App\\.[jt]sx?|main\\.[jt]sx?)$/i.exec(cleaned);
    if (srcMatch && srcMatch[1]) return srcMatch[1].replace(/\\\\/g, '/');
    return cleaned.length <= 200 ? cleaned : cleaned.slice(-200);
  }

  function extractLocationFromStack(stackText) {
    if (!stackText || typeof stackText !== 'string') return null;
    var m = /(?:https?:\\/\\/[^\\s)]+\\/artboard\\/[^/]+\\/[^/]+\\/|\\/@fs\\/[^\\s)]*\\/|\\b)(src\\/[a-zA-Z0-9_./-]+\\.[a-zA-Z0-9]+|index\\.html|index\\.css|App\\.[jt]sx?|main\\.[jt]sx?)(?:\\?[^:\\s)]*)?:(\\d+)(?::(\\d+))?/i.exec(stackText);
    if (!m) return null;
    return {
      sourceFile: m[1].replace(/\\\\/g, '/'),
      line: parseInt(m[2], 10) || undefined,
      column: m[3] ? parseInt(m[3], 10) || undefined : undefined
    };
  }

  function errorHeadingForKind(kind, zh) {
    if (kind === 'css') return zh ? 'CSS 编译错误' : 'CSS Compilation Error';
    if (kind === 'react') return zh ? 'React 渲染崩溃' : 'React Render Error';
    if (kind === 'unhandledrejection') return zh ? '未处理的异步异常' : 'Unhandled Promise Rejection';
    if (kind === 'runtime') return zh ? '预览运行时异常' : 'Runtime Exception';
    return zh ? 'App Runtime 编译错误' : 'App Runtime Compilation Error';
  }

  function renderRuntimeErrorOverlay(payload) {
    var mountHost = document.body || document.documentElement;
    if (!mountHost) return;
    var zh = isZhUi();
    var existing = document.getElementById('fly-runtime-compile-error');
    if (existing && existing.remove) existing.remove();

    var overlay = document.createElement('div');
    overlay.id = 'fly-runtime-compile-error';
    overlay.setAttribute('data-fly-compile-error', 'true');
    overlay.setAttribute('data-fly-runtime-error', 'true');
    overlay.setAttribute('data-fly-error-kind', payload.kind);
    overlay.setAttribute('data-fly-bridge', 'true');
    overlay.setAttribute('data-fly-interactive', 'true');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(15,23,42,0.94);color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-sizing:border-box;';

    var card = document.createElement('div');
    card.style.cssText = 'max-width:560px;width:100%;border:1px solid rgba(248,113,113,0.5);border-radius:12px;background:#111827;padding:20px;box-shadow:0 24px 60px rgba(0,0,0,0.55);';

    var header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;';

    var title = document.createElement('div');
    title.style.cssText = 'font-size:13px;font-weight:600;color:#fca5a5;';
    title.textContent = errorHeadingForKind(payload.kind, zh);
    header.appendChild(title);

    if (payload.sourceFile) {
      var locTag = document.createElement('span');
      locTag.style.cssText = 'font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#cbd5e1;background:rgba(30,41,59,0.9);border:1px solid rgba(148,163,184,0.25);border-radius:6px;padding:2px 7px;';
      locTag.textContent = payload.sourceFile + (payload.line ? ':' + payload.line + (payload.column ? ':' + payload.column : '') : '');
      header.appendChild(locTag);
    }

    var pre = document.createElement('pre');
    pre.style.cssText = 'margin:0 0 14px;white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.55;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#e2e8f0;background:rgba(15,23,42,0.75);border:1px solid rgba(148,163,184,0.18);border-radius:8px;padding:12px;max-height:240px;overflow:auto;';
    var detailParts = [payload.message];
    if (payload.stack && payload.stack.indexOf(payload.message) === -1) {
      detailParts.push(payload.stack);
    } else if (payload.stack) {
      detailParts = [payload.stack];
    }
    if (payload.componentStack) {
      detailParts.push('Component Stack:' + payload.componentStack);
    }
    pre.textContent = detailParts.join('\\n\\n');

    var actions = document.createElement('div');
    actions.style.cssText = 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;';

    var fixButton = document.createElement('button');
    fixButton.type = 'button';
    fixButton.setAttribute('data-fly-action', 'fix-with-ai');
    fixButton.textContent = zh ? '让 AI 修复此报错' : 'Fix with AI';
    fixButton.style.cssText = 'padding:7px 14px;font-size:12px;font-weight:600;border-radius:7px;border:1px solid rgba(248,113,113,0.55);background:#dc2626;color:#ffffff;cursor:pointer;';
    fixButton.addEventListener('click', function () {
      fixButton.disabled = true;
      fixButton.textContent = zh ? '已发送至 AI 修复...' : 'Sent to AI...';
      post({ type: 'FLY_FIX_RUNTIME_ERROR', error: payload });
    });

    var retryButton = document.createElement('button');
    retryButton.type = 'button';
    retryButton.setAttribute('data-fly-action', 'retry-preview');
    retryButton.textContent = zh ? '重试预览' : 'Retry Preview';
    retryButton.style.cssText = 'padding:7px 14px;font-size:12px;font-weight:500;border-radius:7px;border:1px solid rgba(148,163,184,0.35);background:#1e293b;color:#f8fafc;cursor:pointer;';
    retryButton.addEventListener('click', function () {
      post({ type: 'FLY_RETRY_PREVIEW', artboardId: ARTBOARD_ID });
      if (window.location && typeof window.location.reload === 'function') {
        window.location.reload();
      }
    });

    actions.appendChild(fixButton);
    actions.appendChild(retryButton);
    card.appendChild(header);
    card.appendChild(pre);
    card.appendChild(actions);
    overlay.appendChild(card);
    mountHost.appendChild(overlay);
  }

  function reportPreviewError(raw) {
    if (!raw || typeof raw !== 'object') return;
    var kind = raw.kind === 'compile' || raw.kind === 'css' || raw.kind === 'react' || raw.kind === 'unhandledrejection' ? raw.kind : 'runtime';
    var message = String(raw.message || 'Unknown preview runtime error').slice(0, 4000);
    var stack = typeof raw.stack === 'string' && raw.stack.trim() ? raw.stack.slice(0, 6000) : undefined;
    var componentStack = typeof raw.componentStack === 'string' && raw.componentStack.trim() ? raw.componentStack.slice(0, 4000) : undefined;
    var sourceFile = normalizeArtboardSourceFile(raw.sourceFile);
    var line = typeof raw.line === 'number' && isFinite(raw.line) && raw.line > 0 ? raw.line : undefined;
    var column = typeof raw.column === 'number' && isFinite(raw.column) && raw.column > 0 ? raw.column : undefined;

    if (!sourceFile || !line) {
      var parsedLoc = extractLocationFromStack(stack) || extractLocationFromStack(componentStack) || extractLocationFromStack(message);
      if (parsedLoc) {
        if (!sourceFile) sourceFile = parsedLoc.sourceFile;
        if (!line) line = parsedLoc.line;
        if (!column) column = parsedLoc.column;
      }
    }

    var now = Date.now();
    var dedupeKey = kind + ':' + message.slice(0, 180);
    if (dedupeKey === lastReportedErrorKey && now - lastReportedErrorAt < 400) {
      return;
    }
    lastReportedErrorKey = dedupeKey;
    lastReportedErrorAt = now;

    var payload = {
      artboardId: ARTBOARD_ID,
      kind: kind,
      message: message,
      stack: stack,
      componentStack: componentStack,
      sourceFile: sourceFile,
      line: line,
      column: column,
      timestamp: now
    };
    renderRuntimeErrorOverlay(payload);
    post({ type: 'FLY_RUNTIME_ERROR', error: payload });
  }

  window.__FLY_REPORT_PREVIEW_ERROR__ = reportPreviewError;

  window.addEventListener('error', function (ev) {
    if (!ev) return;
    var errObj = ev.error;
    var msg = (errObj && errObj.message) || ev.message || '';
    if (!msg) return;
    reportPreviewError({
      kind: 'runtime',
      message: String(msg),
      stack: errObj && errObj.stack ? String(errObj.stack) : undefined,
      sourceFile: ev.filename,
      line: ev.lineno,
      column: ev.colno
    });
  });

  window.addEventListener('unhandledrejection', function (ev) {
    if (!ev) return;
    var reason = ev.reason;
    var msg = '';
    var stack = undefined;
    if (reason instanceof Error) {
      msg = reason.message || String(reason);
      stack = reason.stack;
    } else if (reason && typeof reason === 'object') {
      msg = typeof reason.message === 'string' ? reason.message : JSON.stringify(reason);
      stack = typeof reason.stack === 'string' ? reason.stack : undefined;
    } else {
      msg = String(reason || 'Unhandled promise rejection');
    }
    reportPreviewError({
      kind: 'unhandledrejection',
      message: msg,
      stack: stack
    });
  });

  window.addEventListener('app:render-error', function (ev) {
    var detail = ev && ev.detail ? ev.detail : {};
    reportPreviewError({
      kind: 'react',
      message: detail.message || 'React render error',
      stack: detail.stack,
      componentStack: detail.componentStack,
      sourceFile: detail.sourceFile,
      line: detail.line,
      column: detail.column
    });
  });

  window.addEventListener('fly:preview-error', function (ev) {
    if (ev && ev.detail) {
      reportPreviewError(ev.detail);
    }
  });

  function checkCssCompileErrorVariable() {
    try {
      if (!window.getComputedStyle || !document.documentElement) return;
      var raw = window.getComputedStyle(document.documentElement).getPropertyValue('--fly-css-compile-error');
      var trimmed = (raw || '').trim();
      if (!trimmed) return;
      var msg = trimmed;
      try {
        msg = JSON.parse(trimmed);
      } catch (_ignore) {
        msg = trimmed.replace(/^["']|["']$/g, '');
      }
      var rawSrc = window.getComputedStyle(document.documentElement).getPropertyValue('--fly-css-compile-source') || '';
      var src = rawSrc.trim().replace(/^["']|["']$/g, '') || 'src/index.css';
      if (msg) {
        reportPreviewError({ kind: 'css', message: msg, sourceFile: src });
      }
    } catch (_err) {
      // ignore style inspection errors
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
    for (var i = 0; i < marqueeSelectedEls.length; i++) {
      marqueeSelectedEls[i].classList.remove('fly-bridge-selected');
    }
    marqueeSelectedEls = [];
  }

  function removeMarqueeBox() {
    if (marqueeBox && marqueeBox.remove) {
      marqueeBox.remove();
    }
    marqueeBox = null;
  }

  function cancelMarquee() {
    marqueeState = null;
    removeMarqueeBox();
  }

  function ensureMarqueeBox() {
    if (marqueeBox) return marqueeBox;
    var box = document.createElement('div');
    box.setAttribute('data-fly-bridge', 'true');
    box.style.position = 'fixed';
    box.style.border = '1.5px solid #2563EB';
    box.style.backgroundColor = 'rgba(37, 99, 235, 0.12)';
    box.style.borderRadius = '3px';
    box.style.pointerEvents = 'none';
    box.style.zIndex = '2147483647';
    document.body.appendChild(box);
    marqueeBox = box;
    return box;
  }

  function rectsIntersect(a, b) {
    if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
    return a.left <= b.left + b.width && a.left + a.width >= b.left && a.top <= b.top + b.height && a.top + a.height >= b.top;
  }

  function rectStrictlyEncloses(outer, inner) {
    return outer.left <= inner.left - 2 && outer.top <= inner.top - 2 && (outer.left + outer.width) >= (inner.left + inner.width + 2) && (outer.top + outer.height) >= (inner.top + inner.height + 2);
  }

  function computeMarqueeSelection(rect) {
    var nodes = Array.prototype.slice.call(document.querySelectorAll('[data-fly-loc]'));
    var items = [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var r = el.getBoundingClientRect();
      if (rectsIntersect(r, rect)) {
        items.push({ el: el, rect: r });
      }
    }
    if (items.length === 0) return [];
    var nonEnclosing = items.filter(function (item) {
      if (!rectStrictlyEncloses(item.rect, rect)) return true;
      var hasMatchedChild = items.some(function (other) {
        return other.el !== item.el && item.el.contains(other.el);
      });
      return !hasMatchedChild;
    });
    var pool = nonEnclosing.length > 0 ? nonEnclosing : items;
    return pool.filter(function (item) {
      return !pool.some(function (other) {
        return other.el !== item.el && other.el.contains(item.el);
      });
    });
  }

  function summarizeMarqueeElements(matchedItems) {
    var locs = [];
    var files = {};
    var fileCount = 0;
    var singleRelPath = undefined;
    var minLine = Infinity;
    var maxLine = 0;
    for (var i = 0; i < matchedItems.length; i++) {
      var el = matchedItems[i].el;
      var loc = el.getAttribute('data-fly-loc');
      if (!loc) continue;
      locs.push(loc);
      var m = /^(.+):(\\d+):(\\d+)$/.exec(loc.trim());
      if (m) {
        var rel = m[1];
        var startLn = parseInt(m[2], 10) || 1;
        if (!files[rel]) {
          files[rel] = true;
          fileCount++;
          if (!singleRelPath) singleRelPath = rel;
        }
        if (startLn < minLine) minLine = startLn;
        var locEnd = el.getAttribute('data-fly-loc-end') || '';
        var endLn = parseInt(locEnd.split(':')[0] || '', 10);
        var effectiveEnd = isFinite(endLn) && endLn >= startLn ? endLn : startLn;
        if (effectiveEnd > maxLine) maxLine = effectiveEnd;
      }
    }
    var summary = { count: locs.length };
    if (fileCount === 1 && singleRelPath && isFinite(minLine) && maxLine > 0) {
      summary.relPath = singleRelPath;
      summary.startLine = minLine;
      summary.endLine = maxLine;
    }
    return { locs: locs, regionSummary: summary };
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

  document.addEventListener('mousedown', function (e) {
    if (mode !== 'design') return;
    if (e.button !== 0) return;
    if (toolMode !== 'marquee' && !e.shiftKey) return;
    e.preventDefault();
    marqueeState = { startX: e.clientX, startY: e.clientY, didDrag: false };
  }, true);

  document.addEventListener('mousemove', function (e) {
    if (!marqueeState || mode !== 'design') return;
    var left = Math.min(marqueeState.startX, e.clientX);
    var top = Math.min(marqueeState.startY, e.clientY);
    var width = Math.abs(e.clientX - marqueeState.startX);
    var height = Math.abs(e.clientY - marqueeState.startY);
    if (width >= 4 || height >= 4) {
      marqueeState.didDrag = true;
      var box = ensureMarqueeBox();
      box.style.left = left + 'px';
      box.style.top = top + 'px';
      box.style.width = width + 'px';
      box.style.height = height + 'px';
    }
  }, true);

  document.addEventListener('mouseup', function (e) {
    if (!marqueeState) return;
    var st = marqueeState;
    marqueeState = null;
    removeMarqueeBox();
    if (!st.didDrag) return;
    var left = Math.min(st.startX, e.clientX);
    var top = Math.min(st.startY, e.clientY);
    var width = Math.abs(e.clientX - st.startX);
    var height = Math.abs(e.clientY - st.startY);
    if (width < 4 || height < 4) return;
    suppressNextClick = true;
    var rect = { left: left, top: top, width: width, height: height };
    var matchedItems = computeMarqueeSelection(rect);
    clearSelected();
    if (matchedItems.length === 0) {
      post({ type: 'FLY_DESELECT', artboardId: ARTBOARD_ID });
      return;
    }
    for (var i = 0; i < matchedItems.length; i++) {
      matchedItems[i].el.classList.add('fly-bridge-selected');
      marqueeSelectedEls.push(matchedItems[i].el);
    }
    var built = summarizeMarqueeElements(matchedItems);
    post({
      type: 'FLY_REGION_SELECTED',
      artboardId: ARTBOARD_ID,
      locs: built.locs,
      rect: rect,
      regionSummary: built.regionSummary
    });
  }, true);

  document.addEventListener('click', function (e) {
    if (mode !== 'design') return;
    if (suppressNextClick) {
      suppressNextClick = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (toolMode === 'marquee') {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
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
        cancelMarquee();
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
    var activeTag = document.activeElement && document.activeElement.tagName ? document.activeElement.tagName : '';
    var inEditable = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT' || (document.activeElement && document.activeElement.isContentEditable);
    if (!inEditable && mode === 'design' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && (e.key === 'm' || e.key === 'M')) {
      e.preventDefault();
      post({
        type: 'FLY_SHORTCUT',
        key: e.key,
        code: e.code,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false
      });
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

  function restoreOptimisticState(restoreContent) {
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
      if (restoreContent) {
        if (tracked.hadSrcAttr && tracked.originalSrcAttr !== null) {
          tracked.el.setAttribute('src', tracked.originalSrcAttr);
        } else if (tracked.el.tagName && tracked.el.tagName.toLowerCase() === 'img') {
          tracked.el.removeAttribute('src');
        }
        if (tracked.textSnapshots && tracked.textSnapshots.length > 0) {
          for (var i = 0; i < tracked.textSnapshots.length; i++) {
            var snap = tracked.textSnapshots[i];
            if (snap.node && snap.node.isConnected) {
              snap.node.nodeValue = snap.originalValue;
            }
          }
        }
      }
    } finally {
      applyingOptimistic = false;
    }
  }

  function applyReactSafeOptimisticText(target, nextText, tracked) {
    if (!target) return;
    var childElements = [];
    var textNodes = [];
    var nonEmptyTextNodes = [];
    for (var i = 0; i < target.childNodes.length; i++) {
      var child = target.childNodes[i];
      if (child.nodeType === 1) {
        childElements.push(child);
      } else if (child.nodeType === 3) {
        textNodes.push(child);
        if ((child.nodeValue || '').trim().length > 0) {
          nonEmptyTextNodes.push(child);
        }
      }
    }

    var onlyBrElements = childElements.length > 0 && childElements.every(function (c) {
      return c.tagName && c.tagName.toLowerCase() === 'br';
    });

    function recordAndSet(node, val) {
      if (tracked && tracked.textSnapshots) {
        var alreadyRecorded = false;
        for (var k = 0; k < tracked.textSnapshots.length; k++) {
          if (tracked.textSnapshots[k].node === node) {
            alreadyRecorded = true;
            break;
          }
        }
        if (!alreadyRecorded) {
          tracked.textSnapshots.push({ node: node, originalValue: node.nodeValue || '' });
        }
      }
      node.nodeValue = val;
    }

    if (childElements.length === 0) {
      if (textNodes.length > 0) {
        recordAndSet(textNodes[0], nextText);
        for (var tIdx = 1; tIdx < textNodes.length; tIdx++) {
          recordAndSet(textNodes[tIdx], '');
        }
      } else {
        var rootEl = document.getElementById('root');
        if (!rootEl || !rootEl.contains(target)) {
          target.textContent = nextText;
        }
      }
      return;
    }

    if (onlyBrElements && nonEmptyTextNodes.length > 0) {
      recordAndSet(nonEmptyTextNodes[0], nextText);
      for (var bIdx = 1; bIdx < nonEmptyTextNodes.length; bIdx++) {
        recordAndSet(nonEmptyTextNodes[bIdx], '');
      }
      return;
    }

    if (nonEmptyTextNodes.length === 1) {
      var single = nonEmptyTextNodes[0];
      var orig = single.nodeValue || '';
      var lead = /^\\s/.test(orig) ? ' ' : '';
      var trail = /\\s$/.test(orig) ? ' ' : '';
      recordAndSet(single, lead + nextText + trail);
    }
  }

  function finishHmrRebind() {
    if (hmrFallbackTimer) {
      clearTimeout(hmrFallbackTimer);
      hmrFallbackTimer = null;
    }
    var rebind = pendingHmrRebind;
    pendingHmrRebind = null;
    restoreOptimisticState(false);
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
    if (e.origin && /^https?:\\/\\//i.test(e.origin)) {
      parentOrigin = e.origin;
    } else if (e.origin === 'file://' || e.origin === 'null') {
      parentOrigin = '*';
    }
    var msg = e.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'FLY_SET_MODE') {
      mode = msg.mode === 'interact' ? 'interact' : 'design';
      document.documentElement.setAttribute('data-fly-mode', mode);
      if (mode === 'interact') {
        cancelMarquee();
        clearSelected();
      }
    } else if (msg.type === 'FLY_SET_TOOL_MODE') {
      toolMode = msg.toolMode === 'marquee' ? 'marquee' : 'select';
      document.documentElement.setAttribute('data-fly-tool', toolMode);
      if (toolMode !== 'marquee') {
        cancelMarquee();
      }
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
      if (!pendingOptimistic || pendingOptimistic.el !== el) {
        var tnInit = el.querySelector('.editable-text') || el;
        pendingOptimistic = {
          el: el,
          loc: msg.loc,
          hadStyleAttr: el.hasAttribute('style'),
          originalStyleAttr: el.getAttribute('style'),
          hadSrcAttr: el.hasAttribute('src'),
          originalSrcAttr: el.getAttribute('src'),
          textTarget: tnInit,
          textSnapshots: []
        };
      }
      applyingOptimistic = true;
      try {
        if (typeof msg.patch.text === 'string' && el.getAttribute('data-el-kind') !== 'dynamic' && el.getAttribute('data-fly-text-dynamic') !== 'true') {
          var tn = el.querySelector('.editable-text') || el;
          applyReactSafeOptimisticText(tn, msg.patch.text, pendingOptimistic);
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
      if (msg.reverted) {
        if (hmrFallbackTimer) {
          clearTimeout(hmrFallbackTimer);
          hmrFallbackTimer = null;
        }
        pendingHmrRebind = null;
        restoreOptimisticState(true);
        if (selectedEl) emitSelection(selectedEl);
        return;
      }
      var nextLoc = msg.nextLoc || msg.prevLoc;
      if (msg.artifactTier === 'app-runtime' || msg.hmrExpected) {
        pendingHmrRebind = { prevLoc: msg.prevLoc, nextLoc: nextLoc };
        if (hmrFallbackTimer) clearTimeout(hmrFallbackTimer);
        hmrFallbackTimer = setTimeout(finishHmrRebind, 700);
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

  if (Array.isArray(window.__FLY_PENDING_ERRORS__) && window.__FLY_PENDING_ERRORS__.length > 0) {
    var queued = window.__FLY_PENDING_ERRORS__.slice();
    window.__FLY_PENDING_ERRORS__.length = 0;
    for (var qi = 0; qi < queued.length; qi++) {
      reportPreviewError(queued[qi]);
    }
  }
  checkCssCompileErrorVariable();
  window.addEventListener('load', checkCssCompileErrorVariable);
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
