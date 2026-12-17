"use strict";

class HipPose {
  constructor(panel, sides, refresh) {
    this.panel = panel;
    this.sides = sides.map(([canvas, output, color, side]) => ({
      canvas, output, color, side, context: canvas.getContext("2d")
    }));
    this.belt = new Path2D("M 57 51 Q 87 38 153 47 Q 162 48 163 58 L 163 75 Q 143 69 119 73 L 59 83 Q 52 80 52 72 L 52 60 Q 52 54 57 51 Z");
    this.shell = new Path2D("M 67 53 Q 79 45 92 52 L 116 64 Q 138 72 144 88 Q 151 105 136 117 Q 124 128 103 121 Q 91 117 85 103 L 65 73 Q 58 62 67 53 Z");
    this.arm = new Path2D("M -9 -3 Q 0 -9 9 -3 L 8 32 Q 8 48 16 58 L 25 72 L 14 81 L 1 64 Q -8 51 -8 36 Z");
    this.cuff = new Path2D("M -7 74 Q 11 65 33 71 Q 42 73 42 79 L 42 91 Q 40 98 21 100 Q 3 101 -9 94 Q -12 92 -12 87 L -12 81 Q -12 77 -7 74 Z");
    this.panel.addEventListener("toggle", refresh);
  }

  setSource(source) {
    this.source = source;
    this.lastTime = null;
    for (const side of this.sides) {
      const key = source && LogData.resolve(source, "angle_" + side.side);
      const column = source?.columns.get(key);
      side.values = column?.kind === "number" ? column.values : null;
      side.valid = source?.columns.get("hip_valid_" + side.side)?.values;
    }
    this.panel.hidden = !this.sides.some(side => side.values);
  }

  draw(cursor) {
    if (this.panel.hidden || !this.panel.open) return;
    const { time, offset, gaps, duration, interval } = this.source;
    const at = cursor - offset;
    if (at === this.lastTime) return;
    this.lastTime = at;
    // Range inputs can round the timestamp when converting it to text.
    const tolerance = Math.min(interval * 1e-6, Math.max(1, Math.abs(at)) * 1e-14);
    const next = at >= -tolerance && at <= duration + tolerance ? LogData.bounds(time, at) : -1;
    for (const side of this.sides) {
      const sample = index => gaps[index] !== 2 && (!side.valid || side.valid[index] === 1)
        ? side.values[index] : NaN;
      let angle = NaN;
      if (side.values && next >= 0) {
        if (time[next] - at <= tolerance) angle = sample(next);
        else if (at - time[next - 1] <= tolerance) angle = sample(next - 1);
        else if (next > 0 && next < time.length && !gaps[next]) {
          const before = sample(next - 1);
          const after = sample(next);
          angle = before + (after - before) * (at - time[next - 1]) / (time[next] - time[next - 1]);
        }
      }
      const available = Number.isFinite(angle);
      const label = available ? Number((angle * (180 / Math.PI)).toFixed(1)) + "°" : "无有效角度";
      if (side.output.textContent !== label) side.output.textContent = label;
      side.output.toggleAttribute("data-missing", !available);
      this.drawSide(side, available ? angle : null);
    }
  }

  drawSide({ canvas, context: ctx, color }, angle) {
    if (!ctx) return;
    ctx.setTransform(canvas.width / 220, 0, 0, canvas.height / 220, 0, 0);
    ctx.clearRect(0, 0, 220, 220);
    ctx.lineWidth = 1;

    // The dashed guide marks the neutral angle.
    ctx.strokeStyle = "#3a4b60";
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(110, 110);
    ctx.lineTo(110, 209);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(110, 104, 92, Math.PI / 4, Math.PI * 3 / 4);
    ctx.stroke();

    this.paint(ctx, this.belt, 42, 82, "#515b6b", "#202833", "#677385");
    ctx.strokeStyle = "#a0a9b6";
    ctx.globalAlpha = .5;
    ctx.beginPath();
    ctx.moveTo(57, 57);
    ctx.quadraticCurveTo(99, 44, 157, 52);
    ctx.stroke();
    ctx.globalAlpha = 1;
    this.paint(ctx, this.shell, 49, 123, "#edf5f6", "#677b90", "#a5b8c5");
    ctx.strokeStyle = "#e5f0f6";
    ctx.beginPath();
    ctx.moveTo(68, 59);
    ctx.quadraticCurveTo(76, 49, 91, 56);
    ctx.lineTo(119, 70);
    ctx.stroke();

    if (angle !== null) {
      ctx.save();
      ctx.translate(110, 104);
      // Positive log angles move toward the right in both side views.
      ctx.rotate(-angle);
      this.paint(ctx, this.arm, 0, 76, "#6b8398", "#253141", "#8296a9");
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(2, 12);
      ctx.lineTo(2, 36);
      ctx.quadraticCurveTo(2, 52, 14, 66);
      ctx.stroke();
      this.paint(ctx, this.cuff, 72, 100, "#536375", "#222c3a", "#687d91");
      ctx.fillStyle = color;
      ctx.fillRect(21, 84, 10, 3);
      ctx.restore();
    }

    ctx.beginPath();
    ctx.arc(110, 104, 15, 0, Math.PI * 2);
    ctx.fillStyle = "#273646";
    ctx.fill();
    ctx.strokeStyle = angle === null ? "#8b9cad" : color;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(110, 104, 7, 0, Math.PI * 2);
    ctx.fillStyle = "#afc1cd";
    ctx.fill();
  }

  paint(ctx, shape, top, bottom, light, dark, edge) {
    const shading = ctx.createLinearGradient(0, top, 12, bottom);
    shading.addColorStop(0, light);
    shading.addColorStop(1, dark);
    ctx.fillStyle = shading;
    ctx.fill(shape);
    ctx.strokeStyle = edge;
    ctx.stroke(shape);
  }
}
