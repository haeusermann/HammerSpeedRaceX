/**
 * Small canvas timeline: commanded resistance (step line) vs. resistance reported in
 * Indoor Bike Data, plus vertical markers for status events. Makes "resistance drops
 * back after being set" visible at a glance.
 */
export class ResistanceChart {
  constructor(canvas, { windowMs = 5 * 60 * 1000 } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.windowMs = windowMs;
    this.reportedScale = 1;
    this.setpoints = []; // {t, v, ok}
    this.reported = []; // {t, v}
    this.markers = []; // {t, label, kind}
    this.#resize();
    new ResizeObserver(() => { this.#resize(); this.draw(); }).observe(canvas);
    // Redraw periodically so the time axis keeps moving.
    setInterval(() => { if (!document.hidden) this.draw(); }, 1000);
  }

  addSetpoint(value, ok = true) {
    this.setpoints.push({ t: Date.now(), v: value, ok });
    this.#schedule();
  }

  addReported(value) {
    this.reported.push({ t: Date.now(), v: value });
    this.#schedule();
  }

  addMarker(label, kind = 'info') {
    this.markers.push({ t: Date.now(), label, kind });
    this.#schedule();
  }

  setReportedScale(factor) {
    this.reportedScale = factor;
    this.draw();
  }

  clear() {
    this.setpoints = [];
    this.reported = [];
    this.markers = [];
    this.draw();
  }

  #pending = false;
  #schedule() {
    if (this.#pending) return;
    this.#pending = true;
    requestAnimationFrame(() => { this.#pending = false; this.draw(); });
  }

  #resize() {
    const dpr = window.devicePixelRatio || 1;
    this.w = this.canvas.clientWidth;
    this.h = this.canvas.clientHeight;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** Drop points that are out of the window, keeping one older point so lines start at the left edge. */
  #prune(t0) {
    const trim = (list) => {
      let i = 0;
      while (i < list.length - 1 && list[i + 1].t < t0) i++;
      if (i > 0) list.splice(0, i);
    };
    trim(this.setpoints);
    trim(this.reported);
    this.markers = this.markers.filter((m) => m.t >= t0);
  }

  draw() {
    const { ctx, w, h } = this;
    if (!w || !h) return;
    const now = Date.now();
    const t0 = now - this.windowMs;
    this.#prune(t0);

    const css = getComputedStyle(this.canvas);
    const color = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
    const cSet = color('--chart-set', '#4fb3ff');
    const cRep = color('--chart-reported', '#ffb547');
    const cMark = color('--chart-marker', '#b48cff');
    const cWarn = color('--chart-warn', '#ff6b6b');
    const cGrid = color('--chart-grid', 'rgba(255,255,255,0.12)');
    const cText = color('--muted', '#9aa7b4');

    ctx.clearRect(0, 0, w, h);
    const pad = { l: 34, r: 8, t: 10, b: 20 };
    const okSet = this.setpoints.filter((p) => p.ok);
    const values = [...okSet.map((p) => p.v), ...this.reported.map((p) => p.v * this.reportedScale)];
    let min = values.length ? Math.min(...values) : 0;
    let max = values.length ? Math.max(...values) : 10;
    if (max - min < 2) { const mid = (max + min) / 2; min = mid - 1; max = mid + 1; }
    const span = max - min;
    min -= span * 0.1;
    max += span * 0.1;

    const x = (t) => pad.l + ((t - t0) / this.windowMs) * (w - pad.l - pad.r);
    const y = (v) => pad.t + (1 - (v - min) / (max - min)) * (h - pad.t - pad.b);

    // Grid and axis labels
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillStyle = cText;
    ctx.strokeStyle = cGrid;
    ctx.lineWidth = 1;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const v = min + ((max - min) * i) / 4;
      const yy = Math.round(y(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(pad.l, yy); ctx.lineTo(w - pad.r, yy); ctx.stroke();
      ctx.fillText(v.toFixed(span < 5 ? 1 : 0), pad.l - 4, yy);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const minutes = Math.round(this.windowMs / 60000);
    for (let m = 0; m <= minutes; m++) {
      const xx = x(t0 + m * 60000);
      ctx.fillText(m === minutes ? 'jetzt' : `−${minutes - m} min`, xx, h - pad.b + 4);
    }

    // Event markers
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (const m of this.markers) {
      const xx = Math.round(x(m.t)) + 0.5;
      ctx.strokeStyle = m.kind === 'warn' ? cWarn : cMark;
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath(); ctx.moveTo(xx, pad.t); ctx.lineTo(xx, h - pad.b); ctx.stroke();
      ctx.fillText(m.label, xx + 3, pad.t);
    }
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(pad.l, 0, w - pad.l - pad.r, h);
    ctx.clip();

    // Reported resistance (line)
    if (this.reported.length) {
      ctx.strokeStyle = cRep;
      ctx.lineWidth = 2;
      ctx.beginPath();
      this.reported.forEach((p, i) => {
        const xx = x(p.t);
        const yy = y(p.v * this.reportedScale);
        if (i === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy);
      });
      ctx.lineTo(x(now), y(this.reported.at(-1).v * this.reportedScale));
      ctx.stroke();
    }

    // Setpoints (step line)
    if (okSet.length) {
      ctx.strokeStyle = cSet;
      ctx.lineWidth = 2;
      ctx.beginPath();
      okSet.forEach((p, i) => {
        const xx = x(p.t);
        if (i === 0) ctx.moveTo(xx, y(p.v)); else { ctx.lineTo(xx, y(okSet[i - 1].v)); ctx.lineTo(xx, y(p.v)); }
      });
      ctx.lineTo(x(now), y(okSet.at(-1).v));
      ctx.stroke();
    }

    // Rejected commands as crosses
    ctx.strokeStyle = cWarn;
    ctx.lineWidth = 2;
    for (const p of this.setpoints.filter((s) => !s.ok)) {
      const xx = x(p.t);
      const yy = y(Math.min(max, Math.max(min, p.v)));
      ctx.beginPath();
      ctx.moveTo(xx - 4, yy - 4); ctx.lineTo(xx + 4, yy + 4);
      ctx.moveTo(xx + 4, yy - 4); ctx.lineTo(xx - 4, yy + 4);
      ctx.stroke();
    }
    ctx.restore();
  }
}
