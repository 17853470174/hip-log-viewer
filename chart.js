"use strict";

const plotColors = ["#5ee4c1", "#ffbd75", "#82b1ff", "#e398f3", "#f08496", "#c4df78", "#9faefc", "#69d8ef"];
const hiddenSeries = new Set();

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function numberText(value, precision = 3) {
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1e5 || (value && Math.abs(value) < 10 ** -precision)) return value.toExponential(2);
  const fixed = value.toFixed(precision);
  return fixed.includes(".") ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

class LogChart {
  constructor(config, host, state, actions) {
    this.state = state;
    this.actions = actions;
    this.series = config.series.map((item, index) => ({
      ...item, color: item.color || plotColors[index % plotColors.length],
      id: JSON.stringify([item.source.id, config.title, item.key])
    }));
    this.step = config.step;
    this.card = element("section", undefined, "card" + (config.wide ? " wide" : ""));
    const head = element("div", undefined, "card-head");
    head.append(element("h2", config.title), element("span", config.unit, "unit"));
    const legend = element("div", undefined, "legend");
    for (const series of this.series) {
      const label = element("label");
      const toggle = element("input");
      toggle.type = "checkbox";
      toggle.checked = !hiddenSeries.has(series.id);
      toggle.style.accentColor = series.color;
      toggle.addEventListener("change", () => {
        if (toggle.checked) hiddenSeries.delete(series.id);
        else hiddenSeries.add(series.id);
        this.cache = null;
        actions.refresh();
      });
      const caption = element("span", series.label);
      caption.style.color = series.color;
      label.append(toggle, caption);
      legend.append(label);
    }
    this.plot = element("div", undefined, "plot");
    this.canvas = element("canvas");
    this.canvas.setAttribute("role", "img");
    this.canvas.setAttribute("aria-label", config.title + "曲线，滚轮缩放，点击定位时间");
    this.tooltip = element("div", undefined, "tooltip");
    this.tooltip.hidden = true;
    this.faultMarkers = element("div", undefined, "chart-faults");
    this.base = element("canvas");
    this.plot.append(this.canvas, this.faultMarkers, this.tooltip);
    this.card.append(head, legend, this.plot);
    host.append(this.card);
    this.bind();
  }

  bind() {
    const canvas = this.canvas;
    const position = event => event.clientX - canvas.getBoundingClientRect().left;
    const timeAt = (x, view = this.state.view) =>
      view[0] + Math.max(0, Math.min(1, (x - this.left) / this.plotWidth)) * (view[1] - view[0]);
    canvas.addEventListener("wheel", event => {
      event.preventDefault();
      this.actions.zoom(Math.exp(Math.max(-1, Math.min(1, event.deltaY * .0025))), timeAt(position(event)));
    }, { passive: false });
    canvas.addEventListener("dblclick", this.actions.reset);
    canvas.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !this.plotWidth) return;
      const x = position(event);
      if (x < this.left || x > this.left + this.plotWidth) return;
      this.drag = { x, end: x, view: this.state.view.slice(), pan: event.shiftKey };
      canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener("pointermove", event => {
      if (!this.plotWidth) return;
      const x = position(event);
      this.hoverX = x;
      this.state.hover = x >= this.left && x <= this.left + this.plotWidth ? timeAt(x) : null;
      this.state.hoverChart = this;
      if (this.drag) {
        this.drag.end = x;
        if (this.drag.pan) {
          const delta = (this.drag.x - x) / this.plotWidth * (this.drag.view[1] - this.drag.view[0]);
          this.actions.range(this.drag.view[0] + delta, this.drag.view[1] + delta);
        }
      }
      this.actions.refresh();
    });
    canvas.addEventListener("pointerup", event => {
      if (!this.drag) return;
      const drag = this.drag;
      this.drag = null;
      const x = position(event);
      if (Math.abs(x - drag.x) < 5) this.actions.seek(timeAt(x));
      else if (!drag.pan) this.actions.range(timeAt(Math.min(x, drag.x)), timeAt(Math.max(x, drag.x)));
      this.actions.refresh();
    });
    canvas.addEventListener("pointercancel", () => {
      this.drag = null;
      this.state.hover = null;
      this.actions.refresh();
    });
    canvas.addEventListener("pointerleave", () => {
      if (this.state.hoverChart === this) {
        this.state.hover = null;
        this.state.hoverChart = null;
      }
      this.actions.refresh();
    });
  }

  draw() {
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (width < 110 || height < 60) return;
    const ratio = window.devicePixelRatio || 1;
    const [start, end] = this.state.view;
    const key = [width, height, ratio, start, end].join("|");
    if (key !== this.cache) {
      this.cache = key;
      this.drawBase(width, height, ratio, start, end);
    }
    const ctx = this.canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(this.base, 0, 0, width, height);
    const xAt = time => this.left + (time - start) * this.plotWidth / (end - start);
    const vertical = (time, color, dashed) => {
      if (time === null || time < start || time > end) return;
      ctx.beginPath();
      ctx.strokeStyle = color;
      ctx.setLineDash(dashed ? [4, 3] : []);
      const x = xAt(time);
      ctx.moveTo(x, this.top);
      ctx.lineTo(x, this.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    vertical(this.state.cursor, "#f7da8c", false);
    vertical(this.state.hover, "#a6b6c9", true);
    if (this.drag && !this.drag.pan) {
      const a = Math.max(this.left, Math.min(this.drag.x, this.drag.end));
      const b = Math.min(this.left + this.plotWidth, Math.max(this.drag.x, this.drag.end));
      ctx.fillStyle = "#61dfbf35";
      ctx.fillRect(a, this.top, b - a, this.bottom - this.top);
    }
    this.drawTooltip(width);
  }

  drawTooltip(width) {
    const time = this.state.hover;
    this.tooltip.hidden = this.state.hoverChart !== this || time === null || Boolean(this.drag);
    if (this.tooltip.hidden) return;
    const values = this.series.filter(series => !hiddenSeries.has(series.id)).map(series => {
      const { source } = series;
      const at = time - source.offset;
      if (at < 0 || at > source.duration) return `${series.label}  —`;
      const index = this.step ? Math.max(0, LogData.bounds(source.time, at, true) - 1) : LogData.nearest(source.time, at);
      const close = Math.abs(source.time[index] - at) <= source.interval * 12;
      const value = source.gaps[index] !== 2 && (close || this.step && !source.gaps[index + 1]) ? series.values[index] : NaN;
      const name = LogData.stateNames[series.key]?.[value];
      return `${series.label}  ${numberText(value)}${name ? " · " + name : ""}`;
    });
    this.tooltip.textContent = [this.actions.timeText(time), ...values].join("\n");
    this.tooltip.style.top = "13px";
    this.tooltip.style.left = Math.max(2, Math.min(this.hoverX + 12, width - this.tooltip.offsetWidth - 4)) + "px";
  }

  renderFaultMarkers(start, end, xAt) {
    const { times, labelsByTime } = this.state.chartFaults;
    const markers = [];
    const last = LogData.bounds(times, end, true);
    // Leave enough space between buttons to keep dense logs easy to navigate.
    const spacing = (end - start) * 18 / this.plotWidth;
    for (let index = LogData.bounds(times, start); index < last;) {
      const at = times[index];
      const next = Math.min(last, Math.max(index + 1, LogData.bounds(times, at + spacing)));
      const extra = next - index - 1;
      const label = [`故障 · ${this.actions.timeText(at)}`, ...labelsByTime.get(at)];
      if (extra) label.push(`附近另有 ${extra} 个故障时间点，放大后可单独定位`);
      const marker = element("button", "!", "chart-fault");
      marker.type = "button";
      marker.style.left = xAt(at) + "px";
      marker.title = label.join("\n");
      marker.setAttribute("aria-label", label.join("，"));
      marker.addEventListener("click", () => this.actions.seek(at, true));
      markers.push(marker);
      index = next;
    }
    this.faultMarkers.style.setProperty("--fault-line-height", (this.bottom - this.top - 5) + "px");
    this.faultMarkers.replaceChildren(...markers);
  }

  drawBase(width, height, ratio, start, end) {
    this.left = 62;
    this.top = 12;
    this.bottom = height - 26;
    this.plotWidth = width - this.left - 14;
    for (const canvas of [this.base, this.canvas]) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const ctx = this.base.getContext("2d");
    ctx.scale(ratio, ratio);
    const visible = this.series.filter(series => !hiddenSeries.has(series.id));
    const groups = visible.map(series => {
      const { time, offset } = series.source;
      const first = Math.max(0, LogData.bounds(time, start - offset) - 1);
      const endIndex = Math.min(time.length, LogData.bounds(time, end - offset, true) + 1);
      return { series, first, endIndex };
    });
    let min = Infinity;
    let max = -Infinity;
    for (const { series, first, endIndex } of groups) {
      if (series.source.offset > end || series.source.duration + series.source.offset < start) continue;
      for (let i = first; i < endIndex; i++) {
        const value = series.values[i];
        if (series.source.gaps[i] === 2 || !Number.isFinite(value)) continue;
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
    const hasData = Number.isFinite(min);
    if (!hasData) [min, max] = [0, 1];
    const pad = (max - min) * .09 || Math.max(.1, Math.abs(max) * .08);
    min -= pad;
    max += pad;
    const heightPlot = this.bottom - this.top;
    const xAt = time => this.left + (time - start) * this.plotWidth / (end - start);
    this.renderFaultMarkers(start, end, xAt);
    const yAt = value => this.bottom - (value - min) * heightPlot / (max - min);
    ctx.font = '11px ui-monospace, monospace';
    ctx.strokeStyle = "#2d3a49";
    ctx.fillStyle = "#9caec5";
    const rawStep = (max - min) / 4;
    const power = 10 ** Math.floor(Math.log10(rawStep));
    const yStep = ([1, 2, 2.5, 5, 10].find(value => value * power >= rawStep)) * power;
    ctx.textAlign = "right";
    for (let i = Math.ceil(min / yStep), last = Math.floor(max / yStep), tick = 0; i <= last && tick < 8; tick++, i++) {
      const value = i * yStep;
      const y = yAt(value);
      ctx.beginPath();
      ctx.moveTo(this.left, y);
      ctx.lineTo(width - 14, y);
      ctx.stroke();
      ctx.fillText(numberText(value, 4), this.left - 7, y + 4);
    }
    const ticks = Math.max(2, Math.floor(this.plotWidth / 100));
    ctx.textAlign = "center";
    for (let i = 0; i <= ticks; i++) {
      const x = this.left + this.plotWidth * i / ticks;
      const time = start + (end - start) * i / ticks;
      ctx.beginPath();
      ctx.moveTo(x, this.top);
      ctx.lineTo(x, this.bottom);
      ctx.stroke();
      ctx.fillText(this.actions.axisText(time, end - start), Math.max(25, Math.min(width - 29, x)), this.bottom + 17);
    }
    if (!hasData) ctx.fillText(visible.length ? "当前窗口没有数据" : "曲线已隐藏", width / 2, height / 2);
    ctx.save();
    ctx.beginPath();
    ctx.rect(this.left, this.top, this.plotWidth, heightPlot);
    ctx.clip();
    for (const group of groups) this.drawLine(ctx, group, xAt, yAt);
    ctx.restore();
  }

  drawLine(ctx, { series, first, endIndex }, xAt, yAt) {
    const { time, gaps, offset } = series.source;
    const { values, color } = series;
    if (first >= endIndex) return;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1.55;
    ctx.beginPath();
    let lastY = null;
    let bucket = -Infinity;
    let low = first;
    let high = first;
    let head = first;
    let tail = -1;
    const point = index => {
      const x = xAt(time[index] + offset);
      const y = yAt(values[index]);
      if (lastY === null) ctx.moveTo(x, y);
      else {
        if (this.step) ctx.lineTo(x, lastY);
        ctx.lineTo(x, y);
      }
      lastY = y;
    };
    const flush = () => {
      if (tail < 0) return;
      if (head === tail && lastY === null) ctx.fillRect(xAt(time[head] + offset) - 1, yAt(values[head]) - 1, 2, 2);
      point(head);
      for (const index of [Math.min(low, high), Math.max(low, high)]) {
        if (index > head && index < tail) point(index);
      }
      if (tail !== head) point(tail);
      tail = -1;
    };
    for (let i = first; i < endIndex; i++) {
      if (!Number.isFinite(values[i]) || gaps[i]) {
        flush();
        lastY = null;
        if (!Number.isFinite(values[i]) || gaps[i] === 2) continue;
      }
      const x = Math.floor(xAt(time[i] + offset));
      if (x !== bucket || tail < 0) {
        flush();
        bucket = x;
        head = low = high = i;
      }
      tail = i;
      if (values[i] < values[low]) low = i;
      if (values[i] > values[high]) high = i;
    }
    flush();
    ctx.stroke();
  }
}
