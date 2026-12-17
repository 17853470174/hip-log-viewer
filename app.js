"use strict";

const byId = id => document.getElementById(id);
const pages = {
  torque: ["力矩跟踪", "左右髋关节的指令与反馈，查看跟踪误差和不同日志的响应。"],
  joints: ["关节运动", "查看双侧髋角、角速度、左右髋速度差和电机电流。"],
  imu: ["IMU 与包络", "对照三轴加速度、原始与校正角速度，以及静止判定包络。"],
  state: ["状态与故障", "定位控制状态切换、故障和控制循环耗时。"],
  custom: ["自定义曲线", "从当前 CSV 选择数值列、时间列和时间单位。"]
};
const state = {
  sources: [], active: null, comparison: "", view: [0, 1], domain: [0, 1], cursor: 0,
  hover: null, hoverChart: null, charts: [], page: "torque", playing: false, loading: false,
  offsets: new Map()
};
let serial = 0;
let pendingDraw = 0;
let metricTimer = 0;
let previousFrame = null;
let playbackFrame = 0;
const hipPose = new HipPose(byId("hipPose"), [
  [byId("hipLeftModel"), byId("hipLeftAngle"), plotColors[0], "l"],
  [byId("hipRightModel"), byId("hipRightAngle"), plotColors[1], "r"]
], refresh);

function timeText(time) {
  const millis = Math.round(Math.abs(time) * 1000);
  const minutes = String(Math.floor(millis / 60000)).padStart(2, "0");
  const seconds = String(Math.floor(millis / 1000) % 60).padStart(2, "0");
  return (time < 0 ? "−" : "") + minutes + ":" + seconds + "." + String(millis % 1000).padStart(3, "0");
}

function axisText(time, span) {
  if (state.axisSource && !state.axisSource.timeKey) return numberText(time, 2);
  return time.toFixed(span >= 100 ? 0 : span >= 10 ? 1 : span >= 1 ? 2 : span >= .01 ? 3 : 5) + " s";
}

function positionText(time) {
  return state.axisSource && !state.axisSource.timeKey ? numberText(time) + " 行" : timeText(time);
}

function refresh() {
  if (pendingDraw) return;
  pendingDraw = requestAnimationFrame(() => {
    pendingDraw = 0;
    hipPose.draw(state.cursor);
    state.charts.forEach(chart => chart.draw());
  });
}

function setRange(start, end, user = true) {
  const [min, max] = state.domain;
  const minimum = Math.min(max - min, Math.max(1e-9, (state.axisSource?.interval || .01) / 2));
  const width = Math.max(minimum, Math.min(max - min, end - start));
  const left = Math.max(min, Math.min(max - width, start));
  state.view = [left, left + width];
  if (user && state.playing) byId("follow").checked = false;
  updateReadout();
  refresh();
  clearTimeout(metricTimer);
  if (state.page === "torque") metricTimer = setTimeout(renderMetrics, 100);
}

function reset() {
  setRange(...state.domain);
}

function zoom(factor, anchor = (state.view[0] + state.view[1]) / 2) {
  setRange(anchor + (state.view[0] - anchor) * factor, anchor + (state.view[1] - anchor) * factor);
}

function updateReadout() {
  byId("seek").value = state.cursor;
  byId("clock").textContent = `${positionText(state.cursor)} / ${positionText(state.domain[1])}`;
  byId("viewRange").textContent = state.axisSource
    ? `可见范围 ${positionText(state.view[0])} – ${positionText(state.view[1])}` : "";
}

function seek(time, follow = false) {
  state.cursor = Math.max(state.domain[0], Math.min(state.domain[1], time));
  if (follow && byId("follow").checked && (state.cursor < state.view[0] || state.cursor > state.view[1])) {
    const width = state.view[1] - state.view[0];
    setRange(state.cursor - width * .2, state.cursor + width * .8, false);
  }
  updateReadout();
  refresh();
}

function stop() {
  state.playing = false;
  if (playbackFrame) cancelAnimationFrame(playbackFrame);
  playbackFrame = 0;
  previousFrame = null;
  byId("play").textContent = "▶";
  byId("play").setAttribute("aria-label", "播放");
}

function playback(now) {
  playbackFrame = 0;
  if (!state.playing) return;
  const elapsed = previousFrame === null ? 0 : (now - previousFrame) / 1000;
  previousFrame = now;
  const rate = state.axisSource.timeKey ? 1 : 30;
  seek(state.cursor + elapsed * rate * Number(byId("speed").value), true);
  if (state.cursor >= state.domain[1]) stop();
  else playbackFrame = requestAnimationFrame(playback);
}

function togglePlay() {
  if (!state.axisSource) return;
  if (state.playing) {
    stop();
    return;
  }
  if (state.cursor >= state.domain[1]) seek(state.domain[0], true);
  state.playing = true;
  byId("play").textContent = "❚❚";
  byId("play").setAttribute("aria-label", "暂停");
  playbackFrame = requestAnimationFrame(playback);
}

function step(direction) {
  const source = state.axisSource;
  if (!source) return;
  stop();
  const relative = state.cursor - source.offset;
  const tolerance = source.interval * 1e-6;
  const next = direction > 0 ? LogData.bounds(source.time, relative + tolerance, true) :
    LogData.bounds(source.time, relative - tolerance) - 1;
  const index = Math.max(0, Math.min(source.count - 1, next));
  seek(source.time[index] + source.offset, true);
}

function notice(message, error = false) {
  const node = byId("notice");
  node.textContent = message;
  node.hidden = !message;
  node.classList.toggle("error", error);
}

function button(label, action) {
  const node = element("button", label);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

function listSources() {
  const host = byId("sources");
  host.replaceChildren();
  byId("sourceCount").textContent = state.sources.length;
  if (!state.sources.length) host.append(element("p", "尚未导入", "muted"));
  for (const source of state.sources) {
    const row = element("div", undefined, "source" + (source === state.active ? " active" : ""));
    const select = button("", () => {
      state.active = source;
      state.comparison = state.comparison === source.id ? "" : state.comparison;
      if (state.page === "torque" && source.type === "IMU") goTo("imu");
      else if (state.page === "imu" && torqueSource(source)) goTo("torque");
      else if (["torque", "imu"].includes(state.page) && source.type === "通用") goTo("custom");
      else render();
    });
    select.setAttribute("aria-pressed", String(source === state.active));
    select.title = source.name;
    select.append(element("span", source.name, "source-name"),
      element("small", `${source.type} · ${source.count.toLocaleString()} 行`));
    const remove = button("×", () => {
      state.sources = state.sources.filter(item => item !== source);
      for (const id of hiddenSeries) {
        if (JSON.parse(id)[0] === source.id) hiddenSeries.delete(id);
      }
      if (state.active === source) state.active = state.sources[0] || null;
      if (state.comparison === source.id) state.comparison = "";
      render();
    });
    remove.setAttribute("aria-label", "移除 " + source.name);
    row.append(select, remove);
    host.append(row);
  }
}

function series(source, key, label, options = {}) {
  const actual = options.exact ? key : LogData.resolve(source, key);
  const column = source.columns.get(actual);
  if (!column) return null;
  return { key: actual, source, label: label || column.label, values: column.values, color: options.color };
}

function torqueSource(source) {
  return source?.type === "助力";
}

function pageSource(page) {
  const active = state.active;
  if (!active) return null;
  if (page === "torque") return torqueSource(active) ? active : state.sources.find(torqueSource) || active;
  if (page === "imu") return active.type === "IMU" ? active : state.sources.find(source => source.type === "IMU") || active;
  return active;
}

function comparisonFor(source) {
  return state.sources.find(candidate => candidate.id === state.comparison && candidate !== source &&
    torqueSource(candidate) && Boolean(candidate.timeKey) === Boolean(source?.timeKey));
}

function group(title, unit, seriesList, wide = false, step = false) {
  return { title, unit, series: seriesList.filter(Boolean), wide, step };
}

function groups(source, page) {
  const s = (key, label, options) => series(source, key, label, options);
  const pair = (left, right) => [s(left, "左侧"), s(right, "右侧")];
  const xyz = prefix => ["x", "y", "z"].map(axis => s(prefix.replace("AXIS", axis), axis.toUpperCase()));
  if (page === "torque") {
    const compare = comparisonFor(source);
    const torque = (key, label, color, comparisonColor) => [
      s(key, label, { color }),
      compare && series(compare, key, "对照 · " + label, { color: comparisonColor })
    ];
    const error = side => {
      const command = s("tau_cmd_" + side);
      const measured = s("tau_meas_" + side);
      if (!command || !measured) return null;
      source.errors ??= {};
      source.errors[side] ??= Float64Array.from(command.values, (value, i) => measured.values[i] - value);
      return { source, key: "error_" + side, label: side === "l" ? "左侧" : "右侧", values: source.errors[side] };
    };
    return ["l", "r"].map(side => group(side === "l" ? "左髋 · 力矩" : "右髋 · 力矩", "N·m", [
      ...torque("tau_cmd_" + side, "指令力矩", "#5ee4c1", "#82b1ff"),
      ...torque("tau_meas_" + side, "反馈力矩", "#ffbd75", "#e398f3")
    ])).concat(group("跟踪误差（反馈减指令）", "N·m", [error("l"), error("r")], true));
  }
  if (page === "joints") {
    const [left, right] = pair("vel_l", "vel_r");
    let difference;
    if (left && right) {
      source.hipVelocityDifference ??= Float64Array.from(left.values, (value, i) => value - right.values[i]);
      difference = {
        source, key: "hip_velocity_difference", label: "左髋 − 右髋", values: source.hipVelocityDifference
      };
    }
    const gait = [
      group("步频", "Hz", [s("cadence_hz", "步频")]),
      group("步态相位", "rad", pair("phase_l", "phase_r")),
      group("步态幅值", "rad", pair("amp_l", "amp_r"))
    ];
    return [
      group("髋关节角度", "rad", pair("angle_l", "angle_r")),
      group("髋关节角速度", "rad/s", [left, right]),
      group("左右髋速度差", "rad/s", [difference]),
      group("电机电流", "A", pair("iq_l", "iq_r")),
      ...gait.filter(chart => chart.series.some(curve =>
        curve.values.some(value => Number.isFinite(value) && value !== 0)))
    ];
  }
  if (page === "imu") return [
    group("三轴线加速度", "m/s²", xyz("acc_AXIS_mps2")),
    group("校正角速度", "rad/s", xyz("gyro_corrected_AXIS_rad_s")),
    group("原始角速度", "rad/s", xyz("gyro_raw_AXIS_rad_s")),
    group("角速度包络", "rad/s", [s("gyro_env_rad_s", "角速度包络")]),
    group("加速度包络", "m/s²", [s("acc_env_mps2", "加速度包络")]),
    group("IMU 运动状态", "", [s("detector_state", "检测状态")], false, true),
    group("关节反馈数据龄", "ms", [s("joint_age_ms", "数据龄")]),
    group("关节反馈有效位", "", pair("hip_valid_l", "hip_valid_r"), false, true)
  ];
  if (page === "state") return [
    group("控制 / 运动检测状态", "", [s("state", "控制状态"), s("detector_state", "IMU 检测状态")], false, true),
    group("故障码", "", [s("faults", "控制器"), s("bfault_l", "左电控"), s("bfault_r", "右电控")], false, true),
    group("助力等级与行走判定", "", [s("level", "助力等级"), s("walking", "行走"), s("confidence", "步态置信度")]),
    group("控制循环耗时", "µs", [s("exec_us", "执行耗时"), s("jitter_us", "周期抖动")]),
    group("电机温度", "°C", pair("temp_l", "temp_r")),
    group("阻尼系数", "N·m·s/rad", pair("kd_l", "kd_r")),
    group("运行模式", "", [s("mode", "振荡器模式"), s("qsys_l", "左电控模式"), s("qsys_r", "右电控模式")], false, true)
  ];
  return [group("所选列", "", [...source.selected].map(key => s(key, undefined, { exact: true })), true)];
}

function labeled(label, control) {
  const node = element("label", label);
  node.append(control);
  return node;
}

function selectBox(options, selected, change) {
  const node = element("select");
  for (const [value, label] of options) {
    const option = element("option", label);
    option.value = value;
    node.append(option);
  }
  node.value = selected;
  node.addEventListener("change", () => change(node.value));
  return node;
}

function addSettings(source) {
  const host = byId("settings");
  if (state.page === "torque") {
    if (!torqueSource(source)) return;
    const box = element("div", undefined, "settings");
    const compare = comparisonFor(source);
    const options = state.sources.filter(item => item !== source && torqueSource(item) && Boolean(item.timeKey) === Boolean(source.timeKey));
    const select = selectBox([["", "选择另一份助力日志"], ...options.map(item => [item.id, item.name])], compare?.id || "", id => {
      state.comparison = id;
      render();
    });
    select.disabled = !options.length;
    box.append(labeled("对照日志", select));
    if (compare) {
      const input = element("input");
      input.type = "number";
      input.step = "any";
      input.value = compare.offset;
      input.addEventListener("change", () => {
        state.offsets.set(compare.id, Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : 0);
        render();
      });
      box.append(labeled(source.timeKey ? "对照偏移 (s)" : "对照偏移 (行)", input),
        element("span", "各文件首个有效时间归零，正偏移向右移动。", "muted"));
    }
    host.append(box);
    return;
  }
  if (state.page !== "custom") return;
  const box = element("div", undefined, "settings");
  const keys = [...source.columns.keys()];
  source.selected ??= new Set(keys.filter(key => key !== source.timeKey).slice(0, 3));
  const changeTime = (key, unit) => {
    LogData.setTime(source, key, unit);
    if (key) source.selected.delete(key);
    render(true);
  };
  const clock = selectBox([["", "行索引"], ...keys.map(key => [key, source.columns.get(key).label])],
    source.timeKey, key => changeTime(key, "auto"));
  const unit = selectBox([["auto", "自动"], ["s", "秒 (s)"], ["ms", "毫秒 (ms)"], ["us", "微秒 (µs)"], ["ns", "纳秒 (ns)"]],
    source.timeUnit, value => changeTime(source.timeKey, value));
  unit.disabled = !source.timeKey || source.columns.get(source.timeKey)?.kind === "date";
  const search = element("input");
  search.type = "search";
  search.placeholder = "筛选列名";
  const fields = element("div", undefined, "fields");
  for (const key of keys.filter(item => item !== source.timeKey)) {
    const check = element("input");
    check.type = "checkbox";
    check.checked = source.selected.has(key);
    check.addEventListener("change", () => {
      if (check.checked) source.selected.add(key);
      else source.selected.delete(key);
      renderCharts(source);
    });
    const row = element("label");
    row.append(check, document.createTextNode(source.columns.get(key).label));
    fields.append(row);
  }
  search.addEventListener("input", () => {
    for (const row of fields.children) row.hidden = !row.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
  });
  const details = [
    `${source.count.toLocaleString()} 行`, `${keys.length} 个可绘制字段`,
    source.timeKey ? `约 ${numberText(1 / source.interval, 1)} Hz` : "横轴为行索引",
    source.skipped ? `跳过 ${source.skipped} 行` : "",
    source.invalid ? `${source.invalid} 行时间无效` : "",
    source.resets ? `${source.resets} 次时间回退，已断线并顺延` : ""
  ].filter(Boolean);
  box.append(labeled("时间列", clock), labeled("单位", unit), labeled("字段筛选", search),
    element("span", details.join(" · "), "muted"), fields);
  host.append(box);
}

function renderMetrics() {
  const box = byId("metrics");
  box.replaceChildren();
  const source = state.axisSource;
  if (state.page !== "torque" || !torqueSource(source)) return;
  for (const side of ["l", "r"]) {
    const label = side === "l" ? "左侧" : "右侧";
    const command = series(source, "tau_cmd_" + side)?.values;
    const measured = series(source, "tau_meas_" + side)?.values;
    const first = LogData.bounds(source.time, state.view[0] - source.offset);
    const last = LogData.bounds(source.time, state.view[1] - source.offset, true);
    let cmdPeak = NaN;
    let measPeak = NaN;
    let sum = 0;
    let count = 0;
    for (let i = first; i < last; i++) {
      if (source.gaps[i] === 2) continue;
      const cmd = command?.[i];
      const meas = measured?.[i];
      if (Number.isFinite(cmd)) cmdPeak = Math.max(cmdPeak || 0, Math.abs(cmd));
      if (Number.isFinite(meas)) measPeak = Math.max(measPeak || 0, Math.abs(meas));
      if (Number.isFinite(cmd) && Number.isFinite(meas)) {
        sum += (meas - cmd) ** 2;
        count++;
      }
    }
    for (const [title, value] of [["指令峰值", cmdPeak], ["反馈峰值", measPeak], ["误差 RMS", Math.sqrt(sum / count)]]) {
      const metric = element("div", undefined, "metric");
      metric.append(element("span", `${label} ${title}`), element("strong", numberText(value, 2)), element("small", "N·m"));
      box.append(metric);
    }
  }
}

function renderCharts(source) {
  const host = byId("content");
  host.replaceChildren();
  state.charts = [];
  state.hoverChart = state.hover = null;
  const configs = source ? groups(source, state.page).filter(config => config.series.length) : [];
  if (!configs.length) {
    const empty = element("section", undefined, "empty");
    if (!source) {
      empty.append(element("h2", "导入一份 CSV 开始分析"),
        element("p", "拖入日志，或先查看内置的髋关节助力与 IMU 示例。"),
        button("体验示例", loadDemo));
    } else {
      empty.append(element("h2", state.page === "custom" ? "勾选要绘制的字段" : "当前日志缺少此页所需字段"),
        element("p", source.name));
      if (state.page !== "custom") {
        const link = element("a", "打开自定义曲线", "primary");
        link.href = "#custom";
        link.style.padding = "7px 12px";
        link.style.borderRadius = "7px";
        empty.append(link);
      }
    }
    host.append(empty);
    return;
  }
  const grid = element("div", undefined, "grid");
  host.append(grid);
  const actions = { zoom, reset, seek, range: setRange, refresh, timeText: positionText, axisText };
  state.charts = configs.map(config => new LogChart(config, grid, state, actions));
  const faultHelp = state.chartFaults.times.length ? " · 点击红色故障标记跳转" : "";
  host.append(element("p", "滚轮缩放 · 框选局部 · Shift + 拖动平移 · 单击定位 · 双击恢复全时段" + faultHelp, "help"));
  refresh();
}

function chartFaults(events, source, compare) {
  const labelsByTime = new Map();
  const add = (sourceEvents, file) => {
    for (const { at, label, fault } of sourceEvents) {
      if (!fault) continue;
      if (!labelsByTime.has(at)) labelsByTime.set(at, new Set());
      labelsByTime.get(at).add(compare ? `${file.name} · ${label}` : label);
    }
  };
  if (source) add(events, source);
  if (compare) add(LogData.events(compare), compare);
  return { times: [...labelsByTime.keys()].sort((a, b) => a - b), labelsByTime };
}

function renderMarkers(events) {
  const host = byId("markers");
  host.replaceChildren();
  const [min, max] = state.domain;
  // One marker per horizontal bucket keeps dense event logs navigable.
  const bucketCount = 180;
  const buckets = new Map();
  for (const event of events) {
    if (event.at < min || event.at > max) continue;
    const percent = (event.at - min) / (max - min);
    const index = Math.floor(percent * bucketCount);
    const previous = buckets.get(index);
    if (!previous || (event.fault && !previous.fault)) buckets.set(index, { ...event, percent });
  }
  for (const event of buckets.values()) {
    const marker = button("", () => seek(event.at, true));
    marker.className = event.fault ? "marker fault" : "marker";
    marker.style.left = event.percent * 100 + "%";
    marker.title = positionText(event.at) + " · " + event.label;
    marker.setAttribute("aria-label", marker.title);
    host.append(marker);
  }
}

function render(resetView = false) {
  const previous = state.axisSource;
  const source = pageSource(state.page);
  const compare = state.page === "torque" ? comparisonFor(source) : null;
  for (const item of state.sources) item.offset = item === compare ? state.offsets.get(item.id) || 0 : 0;
  const events = source ? LogData.events(source) : [];
  state.chartFaults = chartFaults(events, source, compare);
  state.axisSource = source;
  hipPose.setSource(source);
  const min = source ? Math.min(source.offset, compare?.offset ?? source.offset) : 0;
  const max = source ? Math.max(source.offset + source.duration, compare ? compare.offset + compare.duration : min) : 1;
  const previousDomain = state.domain;
  const allVisible = previousDomain[0] === state.view[0] && previousDomain[1] === state.view[1];
  state.domain = [min, max > min ? max : min + (source?.interval || 1)];
  const sameUnits = previous && source && Boolean(previous.timeKey) === Boolean(source.timeKey);
  if (resetView || !sameUnits) {
    stop();
    state.cursor = min;
    reset();
  } else {
    if (allVisible || state.view[1] <= min || state.view[0] >= max) reset();
    else setRange(...state.view, false);
    seek(state.cursor);
  }
  listSources();
  const [title, description] = pages[state.page];
  byId("pageTitle").textContent = title;
  byId("pageDescription").textContent = source ? `${description} 当前 · ${source.name}` : description;
  byId("rangeControls").hidden = !source;
  for (const link of byId("nav").querySelectorAll("a")) {
    if (link.hash === "#" + state.page) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  for (const id of ["prev", "next", "play", "speed", "seek", "follow"]) byId(id).disabled = !source;
  const slider = byId("seek");
  [slider.min, slider.max] = state.domain;
  slider.step = "any";
  updateReadout();
  byId("settings").replaceChildren();
  if (source) addSettings(source);
  renderMetrics();
  renderCharts(source);
  renderMarkers(events);
}

function goTo(page, resetView = false) {
  if (location.hash !== "#" + page) location.hash = page;
  state.page = page;
  render(resetView);
}

async function importEntries(entries, isDemo = false) {
  if (state.loading) return;
  state.loading = true;
  const sources = [];
  const errors = [];
  try {
    for (const { name, read } of entries) {
      notice("正在读取 " + name);
      await new Promise(resolve => setTimeout(resolve, 0));
      try {
        const source = await LogData.parse(await read(), name);
        source.id = String(++serial);
        source.demo = isDemo;
        sources.push(source);
      } catch (error) {
        errors.push(name + " · " + error.message);
      }
    }
    if (sources.length) {
      state.sources.push(...sources);
      state.active = sources.find(torqueSource) || sources.find(source => source.type === "IMU") || sources[0];
      const page = isDemo ? "torque" : state.page === "custom" ? "custom" :
        torqueSource(state.active) ? "torque" : state.active.type === "IMU" ? "imu" : "custom";
      goTo(page, true);
    }
    const resets = sources.filter(source => source.resets)
      .map(source => `${source.name} · 检测到 ${source.resets} 次时间回退，已在曲线中断线并顺延。`);
    const messages = [sources.length ? `已载入 ${sources.length} 份${isDemo ? "合成示例" : "日志"}。` : "", ...resets, ...errors];
    notice(messages.filter(Boolean).join("\n"), Boolean(errors.length));
  } finally {
    state.loading = false;
  }
}

function loadDemo() {
  if (state.loading) return;
  const existing = state.sources.find(item => item.demo && torqueSource(item));
  const imu = state.sources.find(item => item.demo && item.type === "IMU");
  if (existing && imu) {
    state.active = existing;
    goTo("torque", true);
    notice("已切换到合成示例。");
    return;
  }
  const entries = LogData.demo().filter((_, index) => !(index ? imu : existing));
  return importEntries(entries.map(([name, data]) => ({ name, read: () => data })), true);
}

function importFiles(files) {
  const entries = [...files].filter(file => /\.(csv|tsv)$/i.test(file.name))
    .map(file => ({ name: file.webkitRelativePath || file.name, read: () => file.text() }));
  if (!entries.length) notice("所选文件中没有 CSV 或 TSV。", true);
  else return importEntries(entries);
}

byId("demo").addEventListener("click", loadDemo);
byId("openButton").addEventListener("click", () => byId("files").click());
byId("folderButton").addEventListener("click", () => byId("folder").click());
for (const id of ["files", "folder"]) {
  const input = byId(id);
  input.addEventListener("change", () => {
    if (input.files.length) importFiles(input.files);
    input.value = "";
  });
}
document.addEventListener("dragover", event => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  byId("drop").classList.add("dragging");
});
document.addEventListener("dragleave", event => {
  if (!event.relatedTarget) byId("drop").classList.remove("dragging");
});
document.addEventListener("drop", event => {
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  byId("drop").classList.remove("dragging");
  importFiles(event.dataTransfer.files);
});
byId("reset").addEventListener("click", reset);
byId("zoomIn").addEventListener("click", () => zoom(.65));
byId("zoomOut").addEventListener("click", () => zoom(1 / .65));
byId("play").addEventListener("click", togglePlay);
byId("prev").addEventListener("click", () => step(-1));
byId("next").addEventListener("click", () => step(1));
byId("seek").addEventListener("input", event => { stop(); seek(Number(event.target.value), true); });
window.addEventListener("resize", refresh);
window.addEventListener("hashchange", () => {
  const page = location.hash.slice(1);
  const selected = Object.hasOwn(pages, page) ? page : "torque";
  if (state.page !== selected) {
    state.page = selected;
    render();
  }
});
document.addEventListener("keydown", event => {
  if (event.target.closest("input,select,button,a,textarea") || !state.axisSource) return;
  if (event.code === "Space") togglePlay();
  else if (event.key === "ArrowLeft") step(-1);
  else if (event.key === "ArrowRight") step(1);
  else return;
  event.preventDefault();
});
const initial = location.hash.slice(1);
state.page = Object.hasOwn(pages, initial) ? initial : "torque";
render(true);
