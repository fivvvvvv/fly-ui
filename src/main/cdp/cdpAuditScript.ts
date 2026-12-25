import { VIEWPORT_SPECS, type ViewportPreset } from '@shared/constants/workbench'
import type {
  CdpAuditSummary,
  VisualAuditDeterministicMetrics,
  VisualAuditIssue,
} from '@shared/types/domain'

export interface RawDomErrorSignal {
  kind: 'compile' | 'css' | 'react' | 'runtime'
  message: string
  loc?: string
}

export interface RawBrokenImageSignal {
  src: string
  alt: string
  loc?: string
}

export interface RawOverflowSignal {
  selector: string
  overflowPx: number
  loc?: string
}

export interface RawTruncationSignal {
  selector: string
  axis: 'x' | 'y'
  overflowPx: number
  textPreview: string
  loc?: string
}

export interface RawOverlapSignal {
  selectorA: string
  selectorB: string
  overlapRatio: number
  locA?: string
  locB?: string
  textA: string
  textB: string
}

export interface RawZeroSizeSignal {
  tagName: string
  selector: string
  width: number
  height: number
  loc?: string
}

export interface RawDomAuditSnapshot {
  compileErrors: RawDomErrorSignal[]
  runtimeErrors: RawDomErrorSignal[]
  brokenImages: RawBrokenImageSignal[]
  overflowElements: RawOverflowSignal[]
  truncatedTexts: RawTruncationSignal[]
  overlaps: RawOverlapSignal[]
  zeroSizeElements: RawZeroSizeSignal[]
  matchedLocs: string[]
  visibleTextLength: number
  visiblePaintNodes: number
  rootOverflowPx: number
  pageWidth: number
  pageHeight: number
}

export interface CdpFailedResourceEvent {
  url: string
  reason: string
  status?: number
  resourceType?: string
}

export interface BuildCdpAuditSummaryInput {
  artboardId: string
  viewportPreset: ViewportPreset
  domSnapshot: RawDomAuditSnapshot
  cdpExceptions: string[]
  cdpConsoleErrors: string[]
  cdpLogErrors: string[]
  cdpFailedResources: CdpFailedResourceEvent[]
  readyTimedOut: boolean
}

/**
 * 注入至新文档执行前的极简只读观测脚本（零 DOM 视觉副作用），
 * 兜底捕获 app:render-error / error / unhandledrejection 供确定性诊断汇总。
 */
export const CDP_PRELOAD_OBSERVER_SCRIPT = `(function () {
  if (window.__FLY_CDP_OBSERVER_INSTALLED__) return;
  window.__FLY_CDP_OBSERVER_INSTALLED__ = true;
  var list = [];
  window.__FLY_CDP_RUNTIME_ERRORS__ = list;
  function pushErr(kind, message) {
    if (!message || list.length >= 50) return;
    list.push({ kind: kind, message: String(message).slice(0, 1200) });
  }
  window.addEventListener('app:render-error', function (ev) {
    var d = ev && ev.detail ? ev.detail : {};
    pushErr('react', d.message || 'React render error');
  });
  window.addEventListener('error', function (ev) {
    if (!ev) return;
    var msg = (ev.error && ev.error.message) || ev.message || '';
    if (msg) pushErr('runtime', msg);
  });
  window.addEventListener('unhandledrejection', function (ev) {
    if (!ev) return;
    var r = ev.reason;
    var msg = r instanceof Error ? r.message : (r && typeof r === 'object' && typeof r.message === 'string' ? r.message : String(r || 'Unhandled rejection'));
    pushErr('runtime', msg);
  });
})();`

/**
 * 复合就绪等待探针脚本：
 * - 检测编译/运行时错误标记，一旦发现立即 earlyError=true 早退（绝不干等 10s）；
 * - 校验 document.readyState === 'complete'；
 * - app-runtime 校验 #root 非空挂载；
 * - 校验图片完成与字体就绪态。
 */
export function buildReadinessProbeExpression(isAppRuntime: boolean): string {
  return `(function () {
  /* __fly_cdp_ready_probe */
  var compileEl = document.querySelector('[data-fly-compile-error="true"]');
  var runtimeEl = document.querySelector('[data-fly-runtime-error="true"]');
  var cssErr = '';
  try {
    if (document.documentElement && window.getComputedStyle) {
      cssErr = (window.getComputedStyle(document.documentElement).getPropertyValue('--fly-css-compile-error') || '').trim();
    }
  } catch (_e) {}
  var capturedErrs = Array.isArray(window.__FLY_CDP_RUNTIME_ERRORS__) ? window.__FLY_CDP_RUNTIME_ERRORS__ : [];
  if (compileEl || runtimeEl || cssErr || capturedErrs.length > 0) {
    return { ready: true, earlyError: true };
  }
  if (document.readyState !== 'complete') {
    return { ready: false, earlyError: false };
  }
  if (${isAppRuntime ? 'true' : 'false'}) {
    var rootEl = document.getElementById('root');
    if (rootEl) {
      var hasChildren = (rootEl.childElementCount || 0) > 0;
      var hasText = ((rootEl.textContent || '').trim().length > 0);
      if (!hasChildren && !hasText) {
        return { ready: false, earlyError: false };
      }
    }
  }
  var imgs = document.querySelectorAll('img');
  for (var i = 0; i < imgs.length; i++) {
    var img = imgs[i];
    if (img && img.complete === false) {
      return { ready: false, earlyError: false };
    }
  }
  if (document.fonts && document.fonts.status === 'loading') {
    return { ready: false, earlyError: false };
  }
  return { ready: true, earlyError: false };
})()`
}

/**
 * 按 loc 或 selector 定位元素并计算文档绝对裁切框；
 * 显式目标未命中或宽/高 <= 0 时显式上报，绝不回退整页。
 */
export function buildTargetClipExpression(options: { loc?: string; selector?: string }): string {
  const locJson = JSON.stringify(options.loc ?? '')
  const selectorJson = JSON.stringify(options.selector ?? '')
  return `(function () {
  /* __fly_cdp_target_clip */
  var loc = ${locJson};
  var selector = ${selectorJson};
  function escapeAttr(val) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(val);
    }
    return String(val).replace(/(["\\\\])/g, '\\\\$1');
  }
  var el = null;
  try {
    if (loc) {
      el = document.querySelector('[data-fly-loc="' + escapeAttr(loc) + '"]');
    } else if (selector) {
      el = document.querySelector(selector);
    }
  } catch (_err) {
    return { found: false, invalidSelector: true };
  }
  if (!el) {
    return { found: false };
  }
  var rect = el.getBoundingClientRect();
  var width = Number(rect.width) || 0;
  var height = Number(rect.height) || 0;
  if (width <= 0 || height <= 0) {
    return {
      found: true,
      zeroSize: true,
      rect: {
        x: Math.max(0, (Number(rect.left) || 0) + (window.scrollX || 0)),
        y: Math.max(0, (Number(rect.top) || 0) + (window.scrollY || 0)),
        width: width,
        height: height
      }
    };
  }
  return {
    found: true,
    zeroSize: false,
    rect: {
      x: Math.max(0, (Number(rect.left) || 0) + (window.scrollX || 0)),
      y: Math.max(0, (Number(rect.top) || 0) + (window.scrollY || 0)),
      width: width,
      height: height
    }
  };
})()`
}

export const DEFAULT_INSPECT_STYLE_PROPERTIES = [
  'display',
  'position',
  'boxSizing',
  'opacity',
  'visibility',
  'zIndex',
  'overflow',
  'overflowX',
  'overflowY',
  'color',
  'backgroundColor',
  'backgroundImage',
  'fontFamily',
  'fontSize',
  'fontWeight',
  'fontStyle',
  'lineHeight',
  'letterSpacing',
  'textAlign',
  'textDecoration',
  'textOverflow',
  'whiteSpace',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'borderTopStyle',
  'borderTopColor',
  'borderTopLeftRadius',
  'borderTopRightRadius',
  'borderBottomRightRadius',
  'borderBottomLeftRadius',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'marginTop',
  'marginRight',
  'marginBottom',
  'marginLeft',
  'boxShadow',
  'transform',
  'flexDirection',
  'justifyContent',
  'alignItems',
  'gap',
  'gridTemplateColumns',
] as const

/**
 * 盒模型几何与关键计算样式采集脚本（服务于 cdp:inspectComputedStyles 与 Phase 5B 离线 SVG 还原）
 */
export function buildInspectComputedStylesExpression(options: {
  loc?: string
  selector?: string
  maxNodes?: number
  properties?: string[]
}): string {
  const locJson = JSON.stringify(options.loc ?? '')
  const selectorJson = JSON.stringify(options.selector ?? '')
  const maxNodes = Math.max(1, Math.min(300, Math.round(options.maxNodes ?? 60)))
  const propsJson = JSON.stringify(
    options.properties && options.properties.length > 0
      ? options.properties
      : [...DEFAULT_INSPECT_STYLE_PROPERTIES],
  )
  return `(function () {
  /* __fly_cdp_inspect_styles */
  var loc = ${locJson};
  var selector = ${selectorJson};
  var maxNodes = ${maxNodes};
  var props = ${propsJson};
  var skipTags = { SCRIPT: 1, STYLE: 1, META: 1, LINK: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1 };
  function escapeAttr(val) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(val);
    }
    return String(val).replace(/(["\\\\])/g, '\\\\$1');
  }
  function pickStyles(cs) {
    var out = {};
    for (var i = 0; i < props.length; i++) {
      var prop = props[i];
      var val = '';
      if (prop.indexOf('-') >= 0 && typeof cs.getPropertyValue === 'function') {
        val = cs.getPropertyValue(prop) || '';
      } else if (typeof cs[prop] === 'string') {
        val = cs[prop];
      } else if (typeof cs.getPropertyValue === 'function') {
        var kebab = prop.replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); });
        val = cs.getPropertyValue(kebab) || '';
      }
      if (val !== '') {
        out[prop] = String(val);
      }
    }
    return out;
  }
  var root = null;
  if (loc || selector) {
    try {
      root = loc
        ? document.querySelector('[data-fly-loc="' + escapeAttr(loc) + '"]')
        : document.querySelector(selector);
    } catch (_e) {
      return { found: false, nodes: [], truncated: false };
    }
    if (!root) {
      return { found: false, nodes: [], truncated: false };
    }
  } else {
    root = document.body || document.documentElement;
  }
  if (!root) {
    return { found: false, nodes: [], truncated: false };
  }

  var nodes = [];
  var truncated = false;
  var queue = [{ el: root, depth: 0 }];
  while (queue.length > 0) {
    var item = queue.shift();
    var el = item.el;
    if (!el || el.nodeType !== 1) continue;
    var tag = String(el.tagName || '').toUpperCase();
    if (skipTags[tag]) continue;
    var cs = window.getComputedStyle(el);
    if (cs && cs.display === 'none') continue;
    if (nodes.length >= maxNodes) {
      truncated = true;
      break;
    }
    var r = el.getBoundingClientRect();
    var rawText = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    var rawCls = typeof el.className === 'string' ? el.className.trim() : '';
    var locAttr = typeof el.getAttribute === 'function' ? el.getAttribute('data-fly-loc') : null;
    nodes.push({
      tagName: tag.toLowerCase(),
      id: el.id || undefined,
      className: rawCls || undefined,
      loc: locAttr || undefined,
      textPreview: rawText ? rawText.slice(0, 120) : undefined,
      rect: {
        x: Math.round(((Number(r.left) || 0) + (window.scrollX || 0)) * 100) / 100,
        y: Math.round(((Number(r.top) || 0) + (window.scrollY || 0)) * 100) / 100,
        width: Math.round((Number(r.width) || 0) * 100) / 100,
        height: Math.round((Number(r.height) || 0) * 100) / 100
      },
      styles: pickStyles(cs || {}),
      childrenCount: (el.children && el.children.length) || 0,
      depth: item.depth
    });
    if (el.children && el.children.length > 0) {
      for (var c = 0; c < el.children.length; c++) {
        queue.push({ el: el.children[c], depth: item.depth + 1 });
      }
    }
  }
  return { found: true, nodes: nodes, truncated: truncated };
})()`
}

/**
 * 单次批量确定性视觉体检脚本：
 * 采集 6 类信号并执行防误报豁免（滚动容器 overflow-x: auto/scroll/hidden/clip；
 * 刻意省略 text-overflow: ellipsis / -webkit-line-clamp / truncate / line-clamp-*）。
 */
export function buildDeterministicAuditExpression(): string {
  return `(function () {
  /* __fly_cdp_deterministic_audit */
  var compileErrors = [];
  var runtimeErrors = [];
  var brokenImages = [];
  var overflowElements = [];
  var truncatedTexts = [];
  var overlaps = [];
  var zeroSizeElements = [];
  var matchedLocSet = {};

  function getNearestLoc(el) {
    if (!el || typeof el.closest !== 'function') return undefined;
    var hit = el.closest('[data-fly-loc]');
    var val = hit && typeof hit.getAttribute === 'function' ? hit.getAttribute('data-fly-loc') : null;
    if (val) {
      matchedLocSet[val] = true;
      return val;
    }
    return undefined;
  }

  function makeSelectorHint(el) {
    var tag = String((el && el.tagName) || 'node').toLowerCase();
    var id = el && el.id ? '#' + el.id : '';
    var cls = '';
    if (el && typeof el.className === 'string' && el.className.trim()) {
      var parts = el.className.trim().split(/\\s+/).slice(0, 2);
      if (parts.length > 0) cls = '.' + parts.join('.');
    }
    return tag + id + cls;
  }

  function isHiddenByStyle(cs) {
    if (!cs) return false;
    if (cs.display === 'none' || cs.visibility === 'hidden') return true;
    var op = parseFloat(cs.opacity);
    if (isFinite(op) && op <= 0.01) return true;
    return false;
  }

  function isIntentionalTextClip(el, cs) {
    var cls = el && typeof el.className === 'string' ? el.className : '';
    if (/\\b(?:truncate|line-clamp-\\d+)\\b/.test(cls)) return true;
    if (!cs) return false;
    if (cs.textOverflow === 'ellipsis') return true;
    var clamp = String(cs.webkitLineClamp || (typeof cs.getPropertyValue === 'function' ? cs.getPropertyValue('-webkit-line-clamp') : '') || '').trim();
    if (clamp && clamp !== 'none' && clamp !== '0') return true;
    return false;
  }

  function hasScrollOrClipAncestorX(el) {
    var cur = el ? el.parentElement : null;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      var pcs = window.getComputedStyle(cur);
      var pox = String((pcs && (pcs.overflowX || pcs.overflow)) || 'visible').toLowerCase();
      if (pox === 'auto' || pox === 'scroll' || pox === 'hidden' || pox === 'clip') {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  // 1) 编译 / CSS / React ErrorBoundary DOM 标记与捕获的运行时异常
  var compileNodes = document.querySelectorAll('[data-fly-compile-error="true"]');
  for (var ci = 0; ci < compileNodes.length; ci++) {
    var cEl = compileNodes[ci];
    compileErrors.push({
      kind: 'compile',
      message: ((cEl.textContent || '').replace(/\\s+/g, ' ').trim() || 'Compilation error overlay detected').slice(0, 500),
      loc: getNearestLoc(cEl)
    });
  }
  try {
    if (document.documentElement && window.getComputedStyle) {
      var cssCompileVar = (window.getComputedStyle(document.documentElement).getPropertyValue('--fly-css-compile-error') || '').trim();
      if (cssCompileVar) {
        compileErrors.push({ kind: 'css', message: cssCompileVar.slice(0, 500) });
      }
    }
  } catch (_e) {}

  var runtimeNodes = document.querySelectorAll('[data-fly-runtime-error="true"]');
  for (var ri = 0; ri < runtimeNodes.length; ri++) {
    var rEl = runtimeNodes[ri];
    if (rEl.getAttribute && rEl.getAttribute('data-fly-compile-error') === 'true') continue;
    var errKind = (rEl.getAttribute && rEl.getAttribute('data-fly-error-kind')) || 'react';
    runtimeErrors.push({
      kind: errKind === 'react' ? 'react' : 'runtime',
      message: ((rEl.textContent || '').replace(/\\s+/g, ' ').trim() || 'Runtime error boundary triggered').slice(0, 500),
      loc: getNearestLoc(rEl)
    });
  }
  if (Array.isArray(window.__FLY_CDP_RUNTIME_ERRORS__)) {
    for (var ei = 0; ei < window.__FLY_CDP_RUNTIME_ERRORS__.length; ei++) {
      var rec = window.__FLY_CDP_RUNTIME_ERRORS__[ei];
      if (!rec || !rec.message) continue;
      runtimeErrors.push({
        kind: rec.kind === 'react' ? 'react' : 'runtime',
        message: String(rec.message).slice(0, 500)
      });
    }
  }

  // 2) 裂图检测 (img.complete && naturalWidth === 0)
  var imgs = document.querySelectorAll('img');
  for (var ii = 0; ii < imgs.length; ii++) {
    var img = imgs[ii];
    var imgCs = window.getComputedStyle(img);
    if (imgCs && imgCs.display === 'none') continue;
    if (img.complete && (Number(img.naturalWidth) || 0) === 0) {
      brokenImages.push({
        src: String((img.getAttribute && img.getAttribute('src')) || img.src || '').slice(0, 300),
        alt: String((img.getAttribute && img.getAttribute('alt')) || img.alt || '').slice(0, 120),
        loc: getNearestLoc(img)
      });
    }
  }

  // 3) 根文档横向溢出（> 2px 容差）
  var docEl = document.documentElement;
  var bodyEl = document.body;
  var viewportW = window.innerWidth || (docEl && docEl.clientWidth) || 1280;
  var docOverflow = docEl ? Math.max(0, (Number(docEl.scrollWidth) || 0) - (Number(docEl.clientWidth) || viewportW)) : 0;
  var bodyOverflow = bodyEl ? Math.max(0, (Number(bodyEl.scrollWidth) || 0) - (Number(bodyEl.clientWidth) || viewportW)) : 0;
  var rootOverflowPx = Math.max(docOverflow, bodyOverflow);
  if (rootOverflowPx <= 2) rootOverflowPx = 0;

  var allElements = document.querySelectorAll('*');
  var skipTags = { HTML: 1, HEAD: 1, BODY: 1, SCRIPT: 1, STYLE: 1, META: 1, LINK: 1, NOSCRIPT: 1, TEMPLATE: 1, BR: 1, HR: 1, OPTION: 1, SOURCE: 1, TRACK: 1 };
  var interactiveTags = { BUTTON: 1, A: 1, INPUT: 1, SELECT: 1, TEXTAREA: 1, IMG: 1 };
  var textCandidateTags = { H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, P: 1, SPAN: 1, A: 1, BUTTON: 1, LABEL: 1, LI: 1, TD: 1, TH: 1 };

  var visiblePaintNodes = 0;
  var overlapCandidates = [];
  var overflowSeen = {};

  for (var idx = 0; idx < allElements.length; idx++) {
    var el = allElements[idx];
    if (!el || el.nodeType !== 1) continue;
    var tag = String(el.tagName || '').toUpperCase();
    if (skipTags[tag]) continue;
    if (el.getAttribute && (el.getAttribute('data-fly-compile-error') === 'true' || el.getAttribute('data-fly-runtime-error') === 'true')) {
      continue;
    }

    var cs = window.getComputedStyle(el);
    if (isHiddenByStyle(cs)) continue;
    var rect = el.getBoundingClientRect();
    var w = Number(rect.width) || 0;
    var h = Number(rect.height) || 0;
    var loc = getNearestLoc(el);

    // 统计白屏判定的可见绘制元素
    if (w > 0 && h > 0) {
      if (tag === 'IMG' && (Number(el.naturalWidth) || 0) > 0) {
        visiblePaintNodes += 1;
      } else if (tag === 'SVG' || tag === 'CANVAS' || tag === 'VIDEO') {
        visiblePaintNodes += 1;
      } else if (w * h >= 100) {
        var bg = (cs && cs.backgroundColor) || '';
        var borderW = parseFloat((cs && cs.borderTopWidth) || '0') || 0;
        if ((bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') || borderW > 0) {
          visiblePaintNodes += 1;
        }
      }
    }

    // 5) 零宽高关键/交互元素检测
    var inputType = tag === 'INPUT' && el.getAttribute ? String(el.getAttribute('type') || '').toLowerCase() : '';
    var isKeyInteractive = Boolean(interactiveTags[tag] && inputType !== 'hidden') || (el.getAttribute && el.getAttribute('role') === 'button');
    if (isKeyInteractive && (w <= 0 || h <= 0)) {
      if (zeroSizeElements.length < 20) {
        zeroSizeElements.push({
          tagName: tag.toLowerCase(),
          selector: makeSelectorHint(el),
          width: w,
          height: h,
          loc: loc
        });
      }
      continue;
    }

    // 3) 非滚动容器横向溢出检测（> 2px 容差；豁免 overflow-x: auto|scroll|hidden|clip 自身及其滚动后代，以及刻意省略）
    var overflowX = String((cs && (cs.overflowX || cs.overflow)) || 'visible').toLowerCase();
    var overflowY = String((cs && (cs.overflowY || cs.overflow)) || 'visible').toLowerCase();
    var isExemptOverflowX = overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'hidden' || overflowX === 'clip';
    var elOverflowX = (Number(el.scrollWidth) || 0) - (Number(el.clientWidth) || 0);
    if (!isExemptOverflowX && !isIntentionalTextClip(el, cs) && !hasScrollOrClipAncestorX(el)) {
      var rightExcess = (Number(rect.right) || 0) - viewportW;
      var effectiveOverflow = Math.max(elOverflowX, rightExcess);
      if (effectiveOverflow > 2) {
        var dedupKey = loc || makeSelectorHint(el);
        if (!overflowSeen[dedupKey] && overflowElements.length < 20) {
          overflowSeen[dedupKey] = true;
          overflowElements.push({
            selector: makeSelectorHint(el),
            overflowPx: Math.round(effectiveOverflow),
            loc: loc
          });
        }
      }
    }

    // 4a) 异常文本截断检测（仅针对文本排版节点，显式豁免 ellipsis / -webkit-line-clamp / truncate / line-clamp-* 与滚动容器）
    var hasOwnText = Boolean(textCandidateTags[tag]) && ((el.textContent || '').trim().length > 0);
    if (hasOwnText && !isIntentionalTextClip(el, cs)) {
      var yClipped = (overflowY === 'hidden' || overflowY === 'clip') && ((Number(el.scrollHeight) || 0) - (Number(el.clientHeight) || 0) > 4);
      var xClipped = (overflowX === 'hidden' || overflowX === 'clip') && ((Number(el.scrollWidth) || 0) - (Number(el.clientWidth) || 0) > 4);
      if ((yClipped || xClipped) && truncatedTexts.length < 20) {
        truncatedTexts.push({
          selector: makeSelectorHint(el),
          axis: yClipped ? 'y' : 'x',
          overflowPx: Math.round(yClipped ? ((Number(el.scrollHeight) || 0) - (Number(el.clientHeight) || 0)) : ((Number(el.scrollWidth) || 0) - (Number(el.clientWidth) || 0))),
          textPreview: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
          loc: loc
        });
      }
    }

    // 4b) 收集严重元素重叠候选（有可见文本的独立文本/控件节点，排除 fixed/sticky 与 pointer-events: none）
    var pos = String((cs && cs.position) || 'static').toLowerCase();
    var pe = String((cs && cs.pointerEvents) || 'auto').toLowerCase();
    if (
      textCandidateTags[tag] &&
      w >= 8 &&
      h >= 8 &&
      pos !== 'fixed' &&
      pos !== 'sticky' &&
      pe !== 'none' &&
      ((el.textContent || '').trim().length > 0) &&
      overlapCandidates.length < 80
    ) {
      overlapCandidates.push({
        el: el,
        rect: rect,
        area: w * h,
        selector: makeSelectorHint(el),
        loc: loc,
        text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 60)
      });
    }
  }

  // 两两检测严重元素重叠（过滤祖先/后代，要求交集 >= 8x8px 且覆盖较小元素 >= 35%）
  for (var a = 0; a < overlapCandidates.length && overlaps.length < 15; a++) {
    var ca = overlapCandidates[a];
    for (var b = a + 1; b < overlapCandidates.length && overlaps.length < 15; b++) {
      var cb = overlapCandidates[b];
      if (
        (typeof ca.el.contains === 'function' && ca.el.contains(cb.el)) ||
        (typeof cb.el.contains === 'function' && cb.el.contains(ca.el))
      ) {
        continue;
      }
      var xOverlap = Math.min(ca.rect.right, cb.rect.right) - Math.max(ca.rect.left, cb.rect.left);
      var yOverlap = Math.min(ca.rect.bottom, cb.rect.bottom) - Math.max(ca.rect.top, cb.rect.top);
      if (xOverlap >= 8 && yOverlap >= 8) {
        var interArea = xOverlap * yOverlap;
        var minArea = Math.min(ca.area, cb.area);
        var ratio = minArea > 0 ? interArea / minArea : 0;
        if (ratio >= 0.35) {
          overlaps.push({
            selectorA: ca.selector,
            selectorB: cb.selector,
            overlapRatio: Math.round(ratio * 100) / 100,
            locA: ca.loc,
            locB: cb.loc,
            textA: ca.text,
            textB: cb.text
          });
        }
      }
    }
  }

  var visibleText = bodyEl ? ((bodyEl.innerText || bodyEl.textContent || '').replace(/\\s+/g, ' ').trim()) : '';
  var pageWidth = Math.max(viewportW, docEl ? (Number(docEl.scrollWidth) || 0) : 0);
  var pageHeight = Math.max(
    window.innerHeight || 800,
    docEl ? (Number(docEl.scrollHeight) || 0) : 0,
    bodyEl ? (Number(bodyEl.scrollHeight) || 0) : 0
  );

  return {
    compileErrors: compileErrors,
    runtimeErrors: runtimeErrors,
    brokenImages: brokenImages,
    overflowElements: overflowElements,
    truncatedTexts: truncatedTexts,
    overlaps: overlaps,
    zeroSizeElements: zeroSizeElements,
    matchedLocs: Object.keys(matchedLocSet),
    visibleTextLength: visibleText.length,
    visiblePaintNodes: visiblePaintNodes,
    rootOverflowPx: Math.round(rootOverflowPx),
    pageWidth: Math.round(pageWidth),
    pageHeight: Math.round(pageHeight)
  };
})()`
}

function normalizeErrorFingerprint(text: string): string {
  return text
    .replace(/^\[Fly-UI[^\]]*\]\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .slice(0, 140)
}

/**
 * 纯函数聚合 DOM 采集快照与 CDP 协议层事件，输出标准双语 CdpAuditSummary。
 */
export function buildCdpAuditSummary(input: BuildCdpAuditSummaryInput): CdpAuditSummary {
  const { domSnapshot, artboardId, viewportPreset, readyTimedOut } = input
  const issues: VisualAuditIssue[] = []
  let seq = 0
  const nextId = (prefix: string) => `${prefix}-${++seq}`

  const seenErrorFingerprints = new Set<string>()

  // 1a) 编译 / CSS 错误
  let compileErrors = 0
  for (const err of domSnapshot.compileErrors) {
    const fp = normalizeErrorFingerprint(err.message)
    if (seenErrorFingerprints.has(fp)) continue
    seenErrorFingerprints.add(fp)
    compileErrors += 1
    issues.push({
      id: nextId('compile'),
      category: 'compile_error',
      severity: 'critical',
      source: 'deterministic',
      message: `页面存在编译错误：${err.message}`,
      messageEn: `Compilation error detected: ${err.message}`,
      loc: err.loc,
      suggestion: '请修复源码中的语法、导入或样式编译错误。',
      suggestionEn: 'Fix the syntax, import, or CSS compilation error in source files.',
    })
  }

  // 1b) React ErrorBoundary / 未捕获 JS 异常
  let runtimeErrors = 0
  for (const err of domSnapshot.runtimeErrors) {
    const fp = normalizeErrorFingerprint(err.message)
    if (seenErrorFingerprints.has(fp)) continue
    seenErrorFingerprints.add(fp)
    runtimeErrors += 1
    issues.push({
      id: nextId('runtime'),
      category: 'runtime_error',
      severity: 'critical',
      source: 'deterministic',
      message: `页面触发运行时异常：${err.message}`,
      messageEn: `Runtime exception detected: ${err.message}`,
      loc: err.loc,
      suggestion: '排查导致组件渲染崩溃或未捕获异常的逻辑。',
      suggestionEn: 'Fix the logic causing a render crash or uncaught runtime exception.',
    })
  }
  for (const exc of input.cdpExceptions) {
    const fp = normalizeErrorFingerprint(exc)
    if (!fp || seenErrorFingerprints.has(fp)) continue
    seenErrorFingerprints.add(fp)
    runtimeErrors += 1
    issues.push({
      id: nextId('cdp-exc'),
      category: 'runtime_error',
      severity: 'critical',
      source: 'deterministic',
      message: `脚本抛出未捕获异常：${exc}`,
      messageEn: `Uncaught JS exception: ${exc}`,
      suggestion: '修复引发脚本抛出未捕获异常的源码语句。',
      suggestionEn: 'Fix the script statement throwing an uncaught exception.',
    })
  }

  // 1c) Console Error & Log Error（去除已由编译错/ErrorBoundary 记账的同源日志）
  let consoleErrors = 0
  for (const msg of [...input.cdpConsoleErrors, ...input.cdpLogErrors]) {
    const fp = normalizeErrorFingerprint(msg)
    if (!fp || seenErrorFingerprints.has(fp)) continue
    // 如果已登记的编译/运行时错误正文包含于当前 console.error（或相反），视为同源回声跳过
    let duplicateEcho = false
    for (const existingFp of seenErrorFingerprints) {
      if (existingFp.length >= 16 && (fp.includes(existingFp) || existingFp.includes(fp))) {
        duplicateEcho = true
        break
      }
    }
    if (duplicateEcho) continue
    seenErrorFingerprints.add(fp)
    consoleErrors += 1
    issues.push({
      id: nextId('console'),
      category: 'runtime_error',
      severity: 'high',
      source: 'deterministic',
      message: `控制台输出错误：${msg}`,
      messageEn: `Console error logged: ${msg}`,
      suggestion: '检查并消除运行期控制台报错。',
      suggestionEn: 'Investigate and resolve the console error logged at runtime.',
    })
  }

  // 2a) 裂图（img.complete && naturalWidth === 0）
  const brokenImages = domSnapshot.brokenImages.length
  for (const img of domSnapshot.brokenImages) {
    issues.push({
      id: nextId('img'),
      category: 'broken_image',
      severity: 'high',
      source: 'deterministic',
      message: `检测到裂图（src="${img.src || '(空)'}"）`,
      messageEn: `Broken image detected (src="${img.src || '(empty)'}")`,
      loc: img.loc,
      detail: img.alt ? `alt=${img.alt}` : undefined,
      suggestion: '替换为有效的本地资产路径或内联矢量占位图。',
      suggestionEn: 'Replace with a valid local asset path or inline SVG placeholder.',
    })
  }

  // 2b) 失败资源（Network.loadingFailed / HTTP >= 400）
  const seenFailedUrls = new Set<string>()
  let failedResources = 0
  for (const res of input.cdpFailedResources) {
    const key = `${res.url}|${res.status ?? res.reason}`
    if (seenFailedUrls.has(key)) continue
    seenFailedUrls.add(key)
    failedResources += 1
    issues.push({
      id: nextId('resource'),
      category: 'failed_resource',
      severity: 'high',
      source: 'deterministic',
      message: `资源加载失败：${res.url || '(unknown)'} (${res.status ? `HTTP ${res.status}` : res.reason})`,
      messageEn: `Resource failed to load: ${res.url || '(unknown)'} (${res.status ? `HTTP ${res.status}` : res.reason})`,
      suggestion: '确认静态资源或模块路径有效且未触发 404/网络拦截。',
      suggestionEn: 'Verify the asset or module URL resolves cleanly without 404 or network failure.',
    })
  }

  // 3) 横向溢出（根文档 + 非滚动容器，已豁免 overflow-x: auto/scroll/hidden/clip）
  let overflowIssues = 0
  if (domSnapshot.rootOverflowPx > 2) {
    overflowIssues += 1
    issues.push({
      id: nextId('overflow-root'),
      category: 'horizontal_overflow',
      severity: 'high',
      source: 'deterministic',
      message: `根文档发生横向溢出（超出 ${domSnapshot.rootOverflowPx}px）`,
      messageEn: `Root document horizontal overflow (+${domSnapshot.rootOverflowPx}px)`,
      suggestion: '检查宽元素宽度约束或为横向数据区显式添加 overflow-x: auto。',
      suggestionEn: 'Constrain wide element widths or explicitly add overflow-x: auto to scrollable sections.',
    })
  }
  for (const ov of domSnapshot.overflowElements) {
    overflowIssues += 1
    issues.push({
      id: nextId('overflow'),
      category: 'horizontal_overflow',
      severity: 'high',
      source: 'deterministic',
      message: `非滚动容器「${ov.selector}」横向溢出 +${ov.overflowPx}px`,
      messageEn: `Non-scrollable container "${ov.selector}" overflows horizontally by +${ov.overflowPx}px`,
      loc: ov.loc,
      selector: ov.selector,
      suggestion: '调整容器宽度、弹性换行或显式开启横向滚动。',
      suggestionEn: 'Adjust container width, flex wrapping, or enable explicit horizontal scrolling.',
    })
  }

  // 4a) 异常文本截断（已豁免 ellipsis / line-clamp / truncate）
  const truncationIssues = domSnapshot.truncatedTexts.length
  for (const tr of domSnapshot.truncatedTexts) {
    issues.push({
      id: nextId('trunc'),
      category: 'text_truncation',
      severity: 'medium',
      source: 'deterministic',
      message: `文本容器「${tr.selector}」发生非预期${tr.axis === 'y' ? '纵向' : '横向'}裁切（+${tr.overflowPx}px）`,
      messageEn: `Unexpected ${tr.axis === 'y' ? 'vertical' : 'horizontal'} text clipping on "${tr.selector}" (+${tr.overflowPx}px)`,
      loc: tr.loc,
      selector: tr.selector,
      detail: tr.textPreview,
      suggestion: '放宽固定高度/宽度限制，或明确添加 line-clamp / ellipsis 省略样式。',
      suggestionEn: 'Relax fixed height/width constraints or explicitly apply line-clamp / ellipsis.',
    })
  }

  // 4b) 严重元素重叠
  const overlapIssues = domSnapshot.overlaps.length
  for (const ov of domSnapshot.overlaps) {
    const pct = Math.round(ov.overlapRatio * 100)
    issues.push({
      id: nextId('overlap'),
      category: 'overlap',
      severity: 'high',
      source: 'deterministic',
      message: `元素「${ov.selectorA}」与「${ov.selectorB}」存在严重重叠（约 ${pct}%）`,
      messageEn: `Severe element overlap (~${pct}%) between "${ov.selectorA}" and "${ov.selectorB}"`,
      loc: ov.locA ?? ov.locB,
      selector: ov.selectorA,
      suggestion: '检查定位（absolute/negative margin）或网格轨道间距以避免文案互相遮挡。',
      suggestionEn: 'Check absolute positioning, negative margins, or grid spacing to avoid text overlap.',
    })
  }

  // 5a) 零宽高关键/交互元素
  const zeroSizeElements = domSnapshot.zeroSizeElements.length
  for (const zs of domSnapshot.zeroSizeElements) {
    issues.push({
      id: nextId('zero-size'),
      category: 'zero_size',
      severity: 'medium',
      source: 'deterministic',
      message: `关键元素 <${zs.tagName}>（${zs.selector}）渲染尺寸为零（${zs.width}×${zs.height}）`,
      messageEn: `Key element <${zs.tagName}> (${zs.selector}) rendered with zero dimensions (${zs.width}×${zs.height})`,
      loc: zs.loc,
      selector: zs.selector,
      suggestion: '检查元素尺寸、最小宽高或父容器布局坍塌。',
      suggestionEn: 'Inspect element dimensions, min-width/height, or collapsed parent flex/grid layout.',
    })
  }

  // 5b) 白屏判定（文本极少且无可见绘制节点；若已有编译/运行时错误覆盖卡片则不重复误报白屏）
  const hasExplicitErrorCard = compileErrors > 0 || domSnapshot.runtimeErrors.length > 0
  const blankScreen =
    !hasExplicitErrorCard &&
    domSnapshot.visibleTextLength < 4 &&
    domSnapshot.visiblePaintNodes === 0
  if (blankScreen) {
    issues.push({
      id: nextId('blank'),
      category: 'blank_screen',
      severity: 'critical',
      source: 'deterministic',
      message: '页面呈现白屏状态（未检测到有效文本或可见绘制节点）',
      messageEn: 'Blank screen detected (no visible text or painted elements found)',
      suggestion: '检查入口挂载节点 #root、条件渲染守卫与根组件返回值。',
      suggestionEn: 'Inspect #root mount entry, conditional rendering guards, and root component output.',
    })
  }

  const hardFaultCount = issues.length
  const passed = hardFaultCount === 0

  const metrics: VisualAuditDeterministicMetrics = {
    runtimeErrors,
    compileErrors,
    consoleErrors,
    brokenImages,
    failedResources,
    overflowIssues,
    truncationIssues,
    overlapIssues,
    zeroSizeElements,
    blankScreen,
    readyTimedOut,
    hardFaultCount,
  }

  const totalConsoleAndRuntime = compileErrors + runtimeErrors + consoleErrors
  const vpLabel = VIEWPORT_SPECS[viewportPreset]?.label ?? VIEWPORT_SPECS.desktop.label
  const summary = passed
    ? `确定性视觉自检通过（${vpLabel.zh}，0 项故障）${readyTimedOut ? '（注：页面就绪等待超时，已按兜底快照评估）' : ''}`
    : `确定性视觉自检检出 ${hardFaultCount} 项问题（异常 ${totalConsoleAndRuntime}、裂图/资源 ${brokenImages + failedResources}、溢出 ${overflowIssues}、截断/重叠 ${truncationIssues + overlapIssues}${blankScreen ? '、白屏' : ''}）`

  const summaryEn = passed
    ? `Deterministic visual audit passed (${vpLabel.en}, 0 faults)${readyTimedOut ? ' (note: readiness wait timed out; evaluated fallback snapshot)' : ''}`
    : `Deterministic visual audit found ${hardFaultCount} issue(s) (errors ${totalConsoleAndRuntime}, broken images/resources ${brokenImages + failedResources}, overflow ${overflowIssues}, clipping/overlap ${truncationIssues + overlapIssues}${blankScreen ? ', blank screen' : ''})`

  return {
    artboardId,
    passed,
    consoleErrors: totalConsoleAndRuntime,
    overflowIssues,
    brokenImages,
    summary,
    summaryEn,
    viewportPreset,
    metrics,
    issues,
    hardFaultCount,
    matchedLocs: domSnapshot.matchedLocs,
    pageWidth: domSnapshot.pageWidth,
    pageHeight: domSnapshot.pageHeight,
    readyTimedOut,
    auditedAt: new Date().toISOString(),
  }
}
