const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const COLORS = {
  brand: [18, 107, 89, 255],
  white: [255, 255, 255, 255],
  fold: [215, 235, 228, 255]
};

function insideRoundedRect(x, y, left, top, right, bottom, radius) {
  const cx = Math.max(left + radius, Math.min(x, right - radius));
  const cy = Math.max(top + radius, Math.min(y, bottom - radius));
  return Math.hypot(x - cx, y - cy) <= radius;
}

function insideTriangle(x, y, ax, ay, bx, by, cx, cy) {
  const first = (x - bx) * (ay - by) - (ax - bx) * (y - by);
  const second = (x - cx) * (by - cy) - (bx - cx) * (y - cy);
  const third = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
  const negative = first < 0 || second < 0 || third < 0;
  const positive = first > 0 || second > 0 || third > 0;
  return !(negative && positive);
}

function sample(x, y) {
  if (!insideRoundedRect(x, y, 0.025, 0.025, 0.975, 0.975, 0.22)) return [0, 0, 0, 0];
  if (!insideRoundedRect(x, y, 0.275, 0.15, 0.725, 0.845, 0.045)) return COLORS.brand;
  if (insideTriangle(x, y, 0.56, 0.15, 0.725, 0.315, 0.56, 0.315)) return COLORS.fold;

  const arrowShaft = x >= 0.455 && x <= 0.545 && y >= 0.39 && y <= 0.59;
  const arrowHead = insideTriangle(x, y, 0.36, 0.55, 0.64, 0.55, 0.5, 0.705);
  if (arrowShaft || arrowHead) return COLORS.brand;
  return COLORS.white;
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

function renderPng(size) {
  const supersampling = 4;
  const sampleSize = size * supersampling;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const sum = [0, 0, 0, 0];
      for (let sy = 0; sy < supersampling; sy += 1) {
        for (let sx = 0; sx < supersampling; sx += 1) {
          const px = ((x * supersampling + sx + 0.5) / sampleSize);
          const py = ((y * supersampling + sy + 0.5) / sampleSize);
          const color = sample(px, py);
          for (let channel = 0; channel < 4; channel += 1) sum[channel] += color[channel];
        }
      }
      const offset = (y * size + x) * 4;
      for (let channel = 0; channel < 4; channel += 1) {
        pixels[offset + channel] = Math.round(sum[channel] / (supersampling * supersampling));
      }
    }
  }

  const scanlines = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowOffset = y * (size * 4 + 1);
    scanlines[rowOffset] = 0;
    pixels.copy(scanlines, rowOffset + 1, y * size * 4, (y + 1) * size * 4);
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(scanlines, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

const outputDirectory = path.resolve(__dirname, "..", "icons");
for (const size of [16, 32, 48, 128]) {
  fs.writeFileSync(path.join(outputDirectory, `icon${size}.png`), renderPng(size));
}
