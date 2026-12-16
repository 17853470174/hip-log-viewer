"use strict";

const LogData = (() => {
  const timeKeys = [
    "t_s", "sample_time_ns", "timestamp_ns", "timestamp_us", "timestamp_ms", "timestamp_s",
    "imu_ts_us", "time_ns", "time_us", "time_ms", "time_s", "t_ns", "t_us", "t_ms",
    "ts_ns", "ts_us", "ts_ms", "ts_s", "timestamp", "time", "ts", "t", "时间"
  ];
  const stateNames = {
    state: ["INIT", "IDLE", "CALIBRATE", "READY", "ASSIST", "FAULT", "SAFE_STOP"],
    detector_state: ["UNKNOWN", "STILL", "MOVING"]
  };
  const aliases = {
    tau_cmd_l: ["torque_cmd_l", "torque_cmd_nm_l", "left_cmd_torque", "cmd_l"],
    tau_cmd_r: ["torque_cmd_r", "torque_cmd_nm_r", "right_cmd_torque", "cmd_r"],
    tau_meas_l: ["torque_meas_l", "torque_meas_nm_l", "left_feedback_torque", "meas_l"],
    tau_meas_r: ["torque_meas_r", "torque_meas_nm_r", "right_feedback_torque", "meas_r"],
    angle_l: ["hip_angle_l_rad", "angle_l_rad", "left_angle"],
    angle_r: ["hip_angle_r_rad", "angle_r_rad", "right_angle"],
    vel_l: ["hip_velocity_l_rad_s", "vel_l_rad_s", "left_velocity"],
    vel_r: ["hip_velocity_r_rad_s", "vel_r_rad_s", "right_velocity"]
  };

  function* records(text) {
    if (!text.includes('"')) {
      for (const line of text.matchAll(/[^\r\n]+/g)) yield line[0];
      return;
    }
    let quoted = false;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === '"') {
        if (quoted && text[i + 1] === '"') i++;
        else quoted = !quoted;
      } else if (!quoted && (char === "\n" || char === "\r")) {
        if (i > start) yield text.slice(start, i);
        start = i + 1;
      }
    }
    if (!quoted && start < text.length) yield text.slice(start);
  }

  function cells(record, delimiter) {
    if (!record.includes('"')) return record.split(delimiter);
    const fields = [];
    let field = "";
    let quoted = false;
    for (let i = 0; i < record.length; i++) {
      const char = record[i];
      if (char === '"') {
        if (quoted && record[i + 1] === '"') {
          field += char;
          i++;
        } else quoted = !quoted;
      } else if (char === delimiter && !quoted) {
        fields.push(field);
        field = "";
      } else field += char;
    }
    fields.push(field);
    return fields;
  }

  function factor(key, first) {
    if (key.endsWith("_ns")) return 1e-9;
    if (key.endsWith("_us")) return 1e-6;
    if (key.endsWith("_ms")) return 1e-3;
    if (key.endsWith("_s")) return 1;
    // Numeric Unix epochs without a unit suffix.
    const magnitude = Math.abs(first);
    if (magnitude >= 1e17) return 1e-9;
    if (magnitude >= 1e14) return 1e-6;
    return magnitude >= 1e11 ? 1e-3 : 1;
  }

  function setTime(source, key, override = "auto") {
    const column = source.columns.get(key);
    const raw = column?.values;
    const time = new Float64Array(source.count);
    const gaps = new Uint8Array(source.count);
    const diffs = [];
    const first = raw?.find(Number.isFinite) ?? 0;
    const scale = override === "auto" ? factor(key, first) : { s: 1, ms: 1e-3, us: 1e-6, ns: 1e-9 }[override];
    const unit = column?.kind === "date" ? 1e-3 : scale;
    if (raw) {
      for (let i = 1; i < raw.length && diffs.length < 2048; i++) {
        const step = (raw[i] - raw[i - 1]) * unit;
        if (step > 0) diffs.push(step);
      }
    }
    diffs.sort((a, b) => a - b);
    const interval = raw ? diffs[Math.floor(diffs.length / 2)] || 0.01 : 1;
    let previous = first;
    let resets = 0;
    let invalid = 0;
    let last = 0;
    for (let i = 0; i < time.length; i++) {
      if (!raw) {
        time[i] = i;
      } else {
        const current = raw[i];
        const step = (current - previous) * unit;
        if (!Number.isFinite(current)) {
          invalid++;
          gaps[i] = 2;
        } else {
          if (step < 0) {
            resets++;
            last += interval;
            gaps[i] = 1;
          } else {
            last += step;
            if (step > interval * 12 || (i && !Number.isFinite(raw[i - 1]))) gaps[i] = 1;
          }
          previous = current;
        }
        time[i] = last;
      }
    }
    Object.assign(source, { timeKey: key, timeUnit: override, time, gaps, interval, resets, invalid, duration: time.at(-1) || 0 });
  }

  function bounds(array, value, right = false) {
    let start = 0;
    let end = array.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      if (array[middle] < value || (right && array[middle] === value)) start = middle + 1;
      else end = middle;
    }
    return start;
  }

  function nearest(array, value) {
    const index = bounds(array, value);
    if (index === 0) return 0;
    if (index === array.length) return index - 1;
    return value - array[index - 1] <= array[index] - value ? index - 1 : index;
  }

  function resolve(source, key) {
    return [key, ...(aliases[key] || [])].find(candidate => source.columns.has(candidate));
  }

  async function parse(text, name) {
    const lines = records(text.replace(/^\uFEFF/, ""));
    const first = lines.next().value;
    if (!first) throw new Error("文件为空");
    const delimiter = [",", "\t", ";"].sort((a, b) => cells(first, b).length - cells(first, a).length)[0];
    const labels = cells(first, delimiter).map(label => label.trim());
    if (labels.length < 2) throw new Error("需要带表头的 CSV / TSV");
    const used = new Set();
    const keys = labels.map((label, index) => {
      const base = label.toLowerCase().replace(/\s+/g, "_") || `column_${index + 1}`;
      let key = base;
      for (let suffix = 2; used.has(key); suffix++) key = `${base}_${suffix}`;
      used.add(key);
      return key;
    });
    const date = /^(\d{4}[-/]\d\d[-/]\d\d)(?:[T ]|$)/;
    let capacity = 4096;
    let buffers = labels.map(() => new Float64Array(capacity));
    const numeric = labels.map(() => 0);
    const dates = labels.map(() => 0);
    let count = 0;
    let skipped = 0;
    for (const record of lines) {
      if (!record.trim()) continue;
      const fields = cells(record, delimiter);
      if (fields.length !== labels.length || fields.every((field, index) => field.trim() === labels[index])) {
        skipped++;
        continue;
      }
      if (count === capacity) {
        capacity *= 2;
        buffers = buffers.map(buffer => {
          const expanded = new Float64Array(capacity);
          expanded.set(buffer);
          return expanded;
        });
      }
      for (let i = 0; i < fields.length; i++) {
        const field = fields[i].trim();
        let value = field ? Number(field) : NaN;
        if (Number.isFinite(value)) numeric[i]++;
        else if (date.test(field) && Number.isFinite(value = Date.parse(field))) dates[i]++;
        buffers[i][count] = Number.isFinite(value) ? value : NaN;
      }
      count++;
      if (count % 16384 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (!count) throw new Error("表头之后没有可读记录");
    const columns = new Map();
    keys.forEach((key, i) => {
      if (numeric[i] || dates[i]) {
        columns.set(key, { label: labels[i] || key, values: buffers[i].slice(0, count), kind: dates[i] > numeric[i] ? "date" : "number" });
      }
    });
    if (!columns.size) throw new Error("找不到可绘制的数值列或日期列");
    const key = timeKeys.find(candidate => columns.has(candidate)) || "";
    const type = resolve({ columns }, "tau_cmd_l") || resolve({ columns }, "tau_meas_l") ||
      resolve({ columns }, "tau_cmd_r") || resolve({ columns }, "tau_meas_r") ? "助力" :
      columns.has("acc_x_mps2") || columns.has("gyro_env_rad_s") ? "IMU" : "通用";
    const source = { name, columns, count, skipped, type, offset: 0 };
    setTime(source, key);
    return source;
  }

  function events(source) {
    const output = [];
    const keys = ["state", "detector_state", "faults", "bfault_l", "bfault_r"];
    keys.forEach(key => {
      const values = source.columns.get(key)?.values;
      if (!values) return;
      let previous = values[0];
      for (let i = 0; i < values.length; i++) {
        const value = values[i];
        if (source.gaps[i] === 2 || !Number.isFinite(value) || (value === previous && i > 0)) continue;
        previous = value;
        const fault = !stateNames[key] && value !== 0 || key === "state" && value === 5;
        if (i === 0 && !fault) continue;
        const label = stateNames[key]?.[value] ?? `${key} ${stateNames[key] ? value : "0x" + value.toString(16)}`;
        output.push({ at: source.time[i] + source.offset, label, fault });
      }
    });
    return output.sort((a, b) => a.at - b.at);
  }

  function demo() {
    const motion = ["t_s,state,faults,angle_l,angle_r,vel_l,vel_r,phase_l,phase_r,amp_l,amp_r,cadence_hz,confidence,walking,tau_cmd_l,tau_cmd_r,tau_meas_l,tau_meas_r,level,jitter_us,exec_us,mode,iq_l,iq_r,temp_l,temp_r,bfault_l,bfault_r,qsys_l,qsys_r,kd_l,kd_r"];
    const imu = ["imu_ts_us,sample_time_ns,acc_x_mps2,acc_y_mps2,acc_z_mps2,gyro_raw_x_rad_s,gyro_raw_y_rad_s,gyro_raw_z_rad_s,gyro_corrected_x_rad_s,gyro_corrected_y_rad_s,gyro_corrected_z_rad_s,acc_env_mps2,gyro_env_rad_s,detector_state,joint_time_ns,joint_age_ms,hip_angle_l_rad,hip_angle_r_rad,hip_velocity_l_rad_s,hip_velocity_r_rad_s,hip_valid_l,hip_valid_r"];
    const frequency = 0.84;
    const cycle = 2 * Math.PI * frequency;
    const envelope = t => Math.max(0, Math.min(1, (t - 2) / .65, (15 - t) / .55) + Math.min(1, Math.max(0, (t - 18) / .7), Math.max(0, (26 - t) / .55)));
    const wave = t => envelope(t) * Math.sin(cycle * t);
    const format = row => row.map(value => Number.isInteger(value) ? value : value.toFixed(6)).join(",");
    for (let i = 0; i <= 3000; i++) {
      const t = i / 100;
      const env = envelope(t);
      const angle = wave(t) * .38;
      const speed = env * Math.cos(cycle * t) * cycle * .38;
      const cmd = wave(t) * (t < 18 ? 3.5 : 5.1);
      const feedback = wave(t - .045) * (t < 18 ? 3.32 : 4.88) + env * .09 * Math.sin(73 * t);
      const fault = t >= 27 && t < 28;
      const phase = cycle * t % (2 * Math.PI);
      motion.push(format([t, fault ? 5 : env > 0 ? 4 : 3, fault ? 1 : 0, angle, -.94 * angle, speed, -.94 * speed,
        phase, (phase + Math.PI) % (2 * Math.PI), env * .38, env * .36, env * frequency, env * .91, +(env > 0),
        cmd, -cmd, feedback, -.96 * feedback, env * (t < 18 ? .55 : .82), 23 + 9 * Math.sin(83 * t), 240 + 31 * Math.cos(59 * t),
        1, feedback / 1.19, -.96 * feedback / 1.19, 29 + t * .052, 29.3 + t * .046, fault ? 1 : 0, 0, 1, 1, .1 + .12 * env, .1 + .12 * env]));
      imu.push(format([20000000 + i * 10000, 20000000000 + i * 10000000, angle * 2, speed * .5, 9.81 + angle * 2,
        .009 + angle, .06 + speed * .23, .12 * angle, angle, speed * .23, .12 * angle,
        env * (.43 + .18 * Math.abs(Math.sin(cycle * t))), env * (.32 + .11 * Math.abs(Math.cos(cycle * t))),
        env > .13 ? 2 : 1, 19997600000 + i * 10000000, 2.4, angle, -.94 * angle, speed, -.94 * speed, 1, 1]));
    }
    return [["motion_log.csv · 示例", motion.join("\n")], ["imu_motion.csv · 示例", imu.join("\n")]];
  }

  return { parse, resolve, bounds, nearest, setTime, events, demo, stateNames };
})();
