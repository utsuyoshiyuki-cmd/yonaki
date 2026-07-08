/* PNGアイコンをピクセル描画で生成（外部依存なし・zlib圧縮）。
 * 使い方: node icons/gen-icons.js
 */
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function lerp(a, b, t) { return a + (b - a) * t; }
function mix(c1, c2, t) {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
}

function drawIcon(size, maskable) {
  const rgba = Buffer.alloc(size * size * 4);
  const S = size;
  const radius = maskable ? S : S * 0.22;         // maskableは角丸なし(全面塗り)
  const cx = S * 0.5, cy = S * 0.5;
  // 三日月中心
  const moonR = S * 0.29;
  const moonX = S * 0.56, moonY = S * 0.46;
  const cutR = moonR * 0.86;
  const cutX = moonX + moonR * 0.42, cutY = moonY - moonR * 0.05;

  // 星の位置
  const stars = [
    [0.28, 0.30, 0.012], [0.22, 0.44, 0.008],
    [0.38, 0.22, 0.007], [0.30, 0.60, 0.006],
  ];

  function roundedInside(x, y) {
    if (maskable) return true;
    const r = radius;
    const dx = Math.min(x, S - x);
    const dy = Math.min(y, S - y);
    if (dx > r || dy > r) return true;
    return (dx - r) ** 2 + (dy - r) ** 2 <= r * r ? true
      : (dx > r || dy > r);
  }

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const i = (y * S + x) * 4;

      if (!roundedInside(x + 0.5, y + 0.5)) {
        rgba[i] = 0; rgba[i + 1] = 0; rgba[i + 2] = 0; rgba[i + 3] = 0;
        continue;
      }

      // 背景グラデ
      const t = (x + y) / (2 * S);
      let col = mix([28, 36, 80], [11, 16, 38], t);
      let a = 255;

      // 星
      for (const [sx, sy, sr] of stars) {
        const d = Math.hypot(x - sx * S, y - sy * S);
        const rr = sr * S;
        if (d < rr) col = mix(col, [255, 255, 255], 1 - d / rr);
      }

      // サウンドの波 (下部)
      const waveBaseY = S * 0.76;
      const amp = S * 0.05;
      const wl = S * 0.28;
      const wy = waveBaseY + Math.sin((x / wl) * Math.PI * 2) * amp;
      const wd = Math.abs(y - wy);
      const wthick = S * 0.018;
      if (wd < wthick) {
        const tw = x / S;
        const wc = mix([124, 140, 255], [255, 158, 203], tw);
        const edge = 1 - wd / wthick;
        col = mix(col, wc, Math.min(1, edge * 1.4));
      }

      // 三日月 (大円 - 切り欠き円)
      const dMoon = Math.hypot(x - moonX, y - moonY);
      const dCut = Math.hypot(x - cutX, y - cutY);
      if (dMoon < moonR && dCut > cutR) {
        const mt = (x - (moonX - moonR)) / (2 * moonR);
        const mc = mix([233, 226, 255], [185, 140, 255], Math.max(0, Math.min(1, mt)));
        // ふちを少しなめらかに
        const edge = Math.min(moonR - dMoon, dCut - cutR);
        const aa = Math.max(0, Math.min(1, edge / 2));
        col = mix(col, mc, aa);
      }

      rgba[i] = Math.round(col[0]);
      rgba[i + 1] = Math.round(col[1]);
      rgba[i + 2] = Math.round(col[2]);
      rgba[i + 3] = a;
    }
  }
  return encodePNG(S, S, rgba);
}

const outDir = __dirname;
const targets = [
  ['icon-192.png', 192, false],
  ['icon-512.png', 512, false],
  ['icon-maskable-512.png', 512, true],
];
for (const [name, size, maskable] of targets) {
  const png = drawIcon(size, maskable);
  fs.writeFileSync(path.join(outDir, name), png);
  console.log('wrote', name, png.length, 'bytes');
}
