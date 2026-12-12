/* ==========================================================================
   Lifeprint — Monochrome ECharts Theme, Accessible Patterns & Lifecycle Manager
   - Lazy chart initialization via IntersectionObserver
   - Debounced ResizeObserver (120ms)
   - Automatic dispose() on unmount or collapse
   - Grayscale luminance + dash styles + marker symbols + aria decals
   ========================================================================== */
(function (global) {
  'use strict';

  const LINE_STYLES = ['solid', 'dashed', 'dotted', [8, 4, 2, 4], [3, 3], [10, 5]];
  const SYMBOLS = ['circle', 'rect', 'diamond', 'triangle', 'emptyCircle', 'roundRect'];
  const DECALS = [
    { symbol: 'none' },
    { symbol: 'rect', dashArrayX: [1, 0], dashArrayY: [2, 4], rotation: Math.PI / 4 },
    { symbol: 'circle', dashArrayX: [2, 3], dashArrayY: [2, 3] },
    { symbol: 'rect', dashArrayX: [4, 3], dashArrayY: [1, 0], rotation: 0 },
    { symbol: 'rect', dashArrayX: [1, 0], dashArrayY: [3, 3], rotation: -Math.PI / 4 },
    { symbol: 'triangle', dashArrayX: [3, 4], dashArrayY: [3, 4] }
  ];

  function readTokens() {
    const cs = getComputedStyle(document.documentElement);
    const get = (k, fb) => (cs.getPropertyValue(k) || '').trim() || fb;
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    return {
      dark: dark,
      style: document.documentElement.getAttribute('data-style') || (dark ? 'dark' : 'light'),
      bg: get('--bg-primary', dark ? '#0A0A0A' : '#FFFFFF'),
      card: get('--bg-card', dark ? '#141414' : '#FFFFFF'),
      text: get('--text-primary', dark ? '#FAFAFA' : '#111111'),
      sub: get('--text-secondary', dark ? '#A3A3A3' : '#666666'),
      muted: get('--text-muted', dark ? '#737373' : '#8C8C8C'),
      border: get('--border-primary', dark ? '#262626' : '#E5E5E5'),
      grid: get('--chart-grid', dark ? '#1C1C1C' : '#F0F0F0'),
      axis: get('--chart-axis', dark ? '#262626' : '#E5E5E5'),
      crosshair: get('--chart-crosshair', dark ? '#737373' : '#A3A3A3'),
      areaFill: get('--chart-area-fill', dark ? 'rgba(245,245,245,0.07)' : 'rgba(23,23,23,0.06)'),
      emptyCell: get('--chart-empty-cell', dark ? '#171717' : '#F3F3F3'),
      accent: get('--accent-primary', dark ? '#7BA7E1' : '#2563EB'),
      activeBg: get('--active-bg', dark ? '#FAFAFA' : '#111111'),
      activeFg: get('--active-fg', dark ? '#111111' : '#FFFFFF'),
      positive: get('--positive', dark ? '#4ADE80' : '#15803D'),
      negative: get('--negative', dark ? '#F87171' : '#B91C1C'),
      font: get('--font-sans', 'Ubuntu, Noto Sans, sans-serif'),
      monoFont: get('--font-mono', 'ui-monospace, monospace'),
      radiusSm: get('--radius-sm', '6px'),
      heat: [
        get('--chart-empty-cell', dark ? '#171717' : '#F3F3F3'),
        get('--chart-heat-1', dark ? '#333333' : '#D9D9D9'),
        get('--chart-heat-2', dark ? '#666666' : '#9E9E9E'),
        get('--chart-heat-3', dark ? '#A8A8A8' : '#525252'),
        get('--chart-heat-4', dark ? '#F5F5F5' : '#171717')
      ],
      series: [
        get('--chart-1', dark ? '#F5F5F5' : '#171717'),
        get('--chart-2', dark ? '#B8B8B8' : '#525252'),
        get('--chart-3', dark ? '#858585' : '#737373'),
        get('--chart-4', dark ? '#5C5C5C' : '#9E9E9E'),
        get('--chart-5', dark ? '#3D3D3D' : '#C4C4C4'),
        get('--chart-6', dark ? '#292929' : '#DCDCDC')
      ],
      tooltipBg: get('--tooltip-bg', dark ? 'rgba(20,20,20,0.97)' : 'rgba(255,255,255,0.97)'),
      tooltipBorder: get('--tooltip-border', dark ? '#333333' : '#D4D4D4'),
      tooltipText: get('--tooltip-text', dark ? '#FAFAFA' : '#111111'),
      tooltipShadow: get('--tooltip-shadow', 'none'),
      reducedMotion: window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    };
  }

  function baseTooltip(tokens, extra) {
    return Object.assign({
      backgroundColor: tokens.tooltipBg,
      borderColor: tokens.tooltipBorder,
      borderWidth: 1,
      padding: [8, 10],
      textStyle: {
        color: tokens.tooltipText,
        fontFamily: tokens.font,
        fontSize: 12
      },
      extraCssText: 'box-shadow: ' + tokens.tooltipShadow + '; border-radius: ' + tokens.radiusSm + ';'
    }, extra || {});
  }

  function baseAxis(tokens, type, extra) {
    return Object.assign({
      type: type || 'category',
      axisLine: { show: type === 'category', lineStyle: { color: tokens.axis, width: 1 } },
      axisTick: { show: false },
      axisLabel: {
        color: tokens.sub,
        fontSize: 11,
        fontFamily: tokens.font
      },
      splitLine: {
        show: type === 'value',
        lineStyle: { color: tokens.grid, width: 1, type: 'solid' }
      }
    }, extra || {});
  }

  function monochromeDataZoom(tokens, xAxisIndex, startPct) {
    const inside = { type: 'inside', start: startPct || 0, end: 100 };
    const slider = {
      type: 'slider',
      height: 14,
      bottom: 4,
      start: startPct || 0,
      end: 100,
      borderColor: tokens.border,
      backgroundColor: tokens.emptyCell,
      fillerColor: tokens.areaFill,
      dataBackground: {
        lineStyle: { color: tokens.muted, width: 1 },
        areaStyle: { color: tokens.border, opacity: 0.35 }
      },
      selectedDataBackground: {
        lineStyle: { color: tokens.series[0], width: 1 },
        areaStyle: { color: tokens.series[2], opacity: 0.25 }
      },
      handleStyle: { color: tokens.card, borderColor: tokens.sub },
      moveHandleStyle: { color: tokens.sub },
      textStyle: { color: tokens.sub, fontSize: 10 }
    };
    if (xAxisIndex !== undefined) {
      inside.xAxisIndex = xAxisIndex;
      slider.xAxisIndex = xAxisIndex;
    }
    return [inside, slider];
  }

  function contrastTextForHex(hexStr) {
    if (!hexStr || typeof hexStr !== 'string' || hexStr[0] !== '#') return '#111111';
    const h = hexStr.length === 4
      ? hexStr[1] + hexStr[1] + hexStr[2] + hexStr[2] + hexStr[3] + hexStr[3]
      : hexStr.slice(1, 7);
    const r = parseInt(h.slice(0, 2), 16) / 255;
    const g = parseInt(h.slice(2, 4), 16) / 255;
    const b = parseInt(h.slice(4, 6), 16) / 255;
    const lin = (c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    return lum > 0.34 ? '#111111' : '#FAFAFA';
  }

  /* Registry for lazy-mounted ECharts instances */
  class ChartRegistry {
    constructor() {
      this.entries = new Map(); // id -> { el, specFn, onClick, instance, visible }
      this.paused = false;
      this._resizeTimer = null;

      if (typeof IntersectionObserver !== 'undefined') {
        this.io = new IntersectionObserver((items) => {
          for (const item of items) {
            const id = item.target.getAttribute('data-chart-id');
            const rec = id ? this.entries.get(id) : null;
            if (!rec) continue;
            rec.visible = item.isIntersecting;
            if (item.isIntersecting && !this.paused) {
              this._mount(id);
            }
          }
        }, { rootMargin: '220px 0px' });
      } else {
        this.io = null;
      }

      if (typeof ResizeObserver !== 'undefined') {
        this.ro = new ResizeObserver(() => {
          if (this._resizeTimer) clearTimeout(this._resizeTimer);
          this._resizeTimer = setTimeout(() => this.resizeAll(), 120);
        });
      } else {
        window.addEventListener('resize', () => {
          if (this._resizeTimer) clearTimeout(this._resizeTimer);
          this._resizeTimer = setTimeout(() => this.resizeAll(), 120);
        });
      }

      document.addEventListener('visibilitychange', () => {
        this.paused = document.hidden;
        if (!this.paused) this.refreshVisible();
      });
    }

    register(id, el, specFn, onClick) {
      if (!el) return;
      const prev = this.entries.get(id);
      if (prev && prev.el !== el) {
        this.dispose(id);
      }
      el.setAttribute('data-chart-id', id);
      const rec = this.entries.get(id) || { el: el, instance: null, visible: false };
      rec.el = el;
      rec.specFn = specFn;
      rec.onClick = onClick || null;
      this.entries.set(id, rec);

      if (this.io) {
        this.io.observe(el);
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.top < window.innerHeight + 220 && rect.bottom > -220) {
          rec.visible = true;
          this._mount(id);
        }
      } else {
        rec.visible = true;
        this._mount(id);
      }
      if (this.ro) this.ro.observe(el);
    }

    _mount(id) {
      const rec = this.entries.get(id);
      if (!rec || !rec.el || !global.echarts) return;
      if (rec.el.offsetParent === null && rec.el.clientWidth === 0) return;
      const tokens = readTokens();
      const option = rec.specFn(tokens);
      if (!option) {
        if (rec.instance) {
          rec.instance.dispose();
          rec.instance = null;
        }
        return;
      }
      if (!rec.instance) {
        rec.instance = global.echarts.init(rec.el, null, {
          renderer: 'canvas',
          devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2)
        });
        if (rec.onClick) {
          rec.instance.on('click', (params) => rec.onClick(params));
        }
      }
      option.animation = !tokens.reducedMotion;
      option.animationDuration = tokens.reducedMotion ? 0 : 160;
      option.animationDurationUpdate = tokens.reducedMotion ? 0 : 140;
      option.animationEasing = 'cubicOut';
      rec.instance.setOption(option, { notMerge: true, lazyUpdate: true });
    }

    refreshAll() {
      for (const [id, rec] of this.entries.entries()) {
        if (rec.instance || rec.visible) {
          this._mount(id);
        }
      }
    }

    refreshVisible() {
      for (const [id, rec] of this.entries.entries()) {
        if (rec.visible) this._mount(id);
      }
    }

    resizeAll() {
      if (this.paused) return;
      for (const rec of this.entries.values()) {
        if (rec.instance && rec.el && rec.el.clientWidth > 0) {
          rec.instance.resize();
        }
      }
    }

    disposeSection(sectionEl) {
      if (!sectionEl) return;
      for (const [id, rec] of this.entries.entries()) {
        if (rec.el && sectionEl.contains(rec.el) && rec.instance) {
          rec.instance.dispose();
          rec.instance = null;
        }
      }
    }

    dispose(id) {
      const rec = this.entries.get(id);
      if (!rec) return;
      if (this.io && rec.el) this.io.unobserve(rec.el);
      if (this.ro && rec.el) this.ro.unobserve(rec.el);
      if (rec.instance) {
        rec.instance.dispose();
        rec.instance = null;
      }
      this.entries.delete(id);
    }

    disposeAll() {
      for (const id of Array.from(this.entries.keys())) {
        this.dispose(id);
      }
    }
  }

  function isMonochromeStyle(tokens) {
    const s = (tokens && tokens.style) || '';
    return s === 'mono' || s === 'bw_minimal' || s === 'bw_noir';
  }

  function resolveSeriesColor(tokens, rawHex, idx) {
    if (isMonochromeStyle(tokens)) {
      return tokens.series[idx % tokens.series.length];
    }
    return rawHex || tokens.series[idx % tokens.series.length];
  }

  global.LP_CHARTS = {
    LINE_STYLES: LINE_STYLES,
    SYMBOLS: SYMBOLS,
    DECALS: DECALS,
    readTokens: readTokens,
    baseTooltip: baseTooltip,
    baseAxis: baseAxis,
    monochromeDataZoom: monochromeDataZoom,
    contrastTextForHex: contrastTextForHex,
    isMonochromeStyle: isMonochromeStyle,
    resolveSeriesColor: resolveSeriesColor,
    registry: new ChartRegistry()
  };
})(window);
