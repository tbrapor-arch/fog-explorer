// Explored pixels drawn from the decoded bitmaps, in this browser.
// "brume": a veil over everything, cleared where you've walked (like Fog of World);
// "traits": your traces drawn as coloured lines.
// Pixels are painted by horizontal runs, and when zoomed out several rows are merged into one,
// so a tile costs a few hundred rectangles instead of tens of thousands.
// thin: true size × thin (at least ~1 screen px), without the thickening that keeps trails readable.
export function paintFog(c, src, color, thin = 0, fogStyle) {
  const cv = document.createElement('canvas'); cv.width = cv.height = 256;
  if (!src) return cv;
  const ctx = cv.getContext('2d');
  const scale = Math.pow(2, c.z - 14);              // screen px per fog px
  const brume = !color && fogStyle === 'brume';
  const dot = thin ? Math.max(scale * thin, thin < 1 ? .8 : 1) : brume ? Math.max(scale * 1.6, 3.5) : Math.max(scale * 1.2, 2.6); // keep thin trails readable when zoomed out
  const off = (dot - scale) / 2, rs = scale >= 1 ? 1 : Math.min(64, Math.floor(1 / scale)), bw = 64 * scale;
  const fx0 = c.x * 256 / scale, fy0 = c.y * 256 / scale, fsz = 256 / scale, m = Math.ceil(dot / scale);
  const bx0 = Math.floor((fx0 - m) / 64), by0 = Math.floor((fy0 - m) / 64), bx1 = Math.floor((fx0 + fsz + m) / 64), by1 = Math.floor((fy0 + fsz + m) / 64);
  if (brume) {
    ctx.fillStyle = 'rgba(70, 84, 104, 0.30)'; ctx.fillRect(0, 0, 256, 256);
    ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = '#000';
  } else ctx.fillStyle = color || '#2b7fd4';
  const h = (rs - 1) * scale + dot;
  const draw = (key, b) => {
    const ox = (Math.floor(key / 65536) * 64 - fx0) * scale - off, oy = ((key % 65536) * 64 - fy0) * scale - off;
    if (ox > 256 || oy > 256 || ox + bw + dot < 0 || oy + bw + dot < 0) return;
    for (let y = 0; y < 64; y += rs) {
      const sy = oy + y * scale;
      if (sy > 256 || sy + h < 0) continue;
      let start = -1;
      for (let xb = 0; xb < 8; xb++) {
        let v = b[y * 8 + xb];
        for (let i = 1; i < rs; i++) v |= b[(y + i) * 8 + xb];
        if (v === 255) { if (start < 0) start = xb * 8; continue; }
        if (!v) { if (start >= 0) { ctx.fillRect(ox + start * scale, sy, (xb * 8 - start - 1) * scale + dot, h); start = -1; } continue; }
        for (let bit = 0; bit < 8; bit++) {
          const x = xb * 8 + bit;
          if (v & (0x80 >> bit)) { if (start < 0) start = x; }
          else if (start >= 0) { ctx.fillRect(ox + start * scale, sy, (x - start - 1) * scale + dot, h); start = -1; }
        }
      }
      if (start >= 0) ctx.fillRect(ox + start * scale, sy, (63 - start) * scale + dot, h);
    }
  };
  const n = (bx1 - bx0 + 1) * (by1 - by0 + 1);
  if (n <= src.size) {
    for (let bx = bx0; bx <= bx1; bx++) for (let by = by0; by <= by1; by++) { const k = bx * 65536 + by, b = src.blocks.get(k); if (b) draw(k, b); }
  } else {
    for (const [k, b] of src.blocks) { const bx = Math.floor(k / 65536), by = k % 65536; if (bx >= bx0 && bx <= bx1 && by >= by0 && by <= by1) draw(k, b); }
  }
  return cv;
}
