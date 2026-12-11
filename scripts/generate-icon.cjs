/**
 * ============================================================
 * 【脚本说明】Pi Shell 原生高清多尺寸图标生成器（scripts/generate-icon.cjs）
 * 【核心职责】
 *   1. 零第三方重依赖，仅使用 Node.js 内置 `zlib`、`fs`、`path` 模块。
 *   2. 采用 5×5 子像素超采样抗锯齿（25x SSAA）与连续曲率超椭圆（Squircle）+ C1 连续几何 SDF，
 *      渲染深邃曜石黑圆角底板（#18181B）与居中纯白几何 `π` 品牌符号（#FFFFFF）。
 *   3. 构造标准 RGBA PNG 数据并封装合法的多尺寸 Windows ICO 容器
 *      （包含 256×256、64×64、48×48、32×32、16×16 共 5 个标准尺寸），
 *      输出 `build/icon.ico` 与高清 `build/icon.png`。
 * ============================================================
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// ============================================================================
// 一、标准 CRC32 校验表与 RGBA PNG 编码器
// ============================================================================

/** 预计算 IEEE 802.3 标准 CRC32 查找表（供 PNG Chunk 校验使用） */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** 计算字节缓冲区的无符号 32 位 CRC32 值 */
function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 构造单个标准 PNG 数据块（Length + Type + Data + CRC32） */
function makePngChunk(typeAscii, dataBuf) {
  const typeBuf = Buffer.from(typeAscii, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);

  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

/**
 * 将直通 RGBA（非预乘 Alpha，每像素 4 字节）像素缓冲区编码为标准 PNG 二进制 Buffer
 */
function encodeRgbaToPng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  // 1. IHDR 头块（8-bit RGBA，ColorType = 6）
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter: adaptive
  ihdr[12] = 0; // interlace: none

  // 2. 构造带每行 Filter=0 前导字节的扫描线并用内置 zlib 高压缩封装 IDAT
  const stride = width * 4;
  const rawScanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const dstRowOffset = y * (stride + 1);
    rawScanlines[dstRowOffset] = 0; // Filter type 0 (None)
    rgba.copy(rawScanlines, dstRowOffset + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(rawScanlines, { level: 9 });

  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * 将 RGBA 缓冲区编码为传统 Win32 32-bit BGRA DIB（BITMAPINFOHEADER + 倒序 BGRA + 1-bit AND 掩码）
 * 说明：Windows ICO 官方规范推荐 256×256 采用 PNG 帧，64/48/32/16 采用 32-bit DIB（或 PNG），
 * 混合封装可同时 100% 兼容 Windows 11/10 资源管理器快捷方式、任务栏、Electron 以及 electron-builder rcedit！
 */
function encodeRgbaToIcoDib(width, height, rgba) {
  const headerSize = 40;
  const xorSize = width * height * 4;
  // AND 掩码每行按 32 位（4 字节）对齐
  const andRowBytes = Math.ceil(width / 32) * 4;
  const andSize = andRowBytes * height;

  const buf = Buffer.alloc(headerSize + xorSize + andSize, 0);
  // BITMAPINFOHEADER (biHeight 在 ICO 内必须为实际高度的 2 倍，包含 XOR + AND 两层)
  buf.writeUInt32LE(headerSize, 0); // biSize
  buf.writeInt32LE(width, 4); // biWidth
  buf.writeInt32LE(height * 2, 8); // biHeight
  buf.writeUInt16LE(1, 12); // biPlanes
  buf.writeUInt16LE(32, 14); // biBitCount
  buf.writeUInt32LE(0, 16); // biCompression = BI_RGB
  buf.writeUInt32LE(xorSize + andSize, 20); // biSizeImage

  // 写入自底向上的 BGRA 像素与 1-bit 透明 AND 掩码
  const andOffsetBase = headerSize + xorSize;
  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y; // DIB 行序自底向上
    for (let x = 0; x < width; x++) {
      const srcIdx = (srcY * width + x) * 4;
      const dstIdx = headerSize + (y * width + x) * 4;
      const r = rgba[srcIdx];
      const g = rgba[srcIdx + 1];
      const b = rgba[srcIdx + 2];
      const a = rgba[srcIdx + 3];

      buf[dstIdx] = b;
      buf[dstIdx + 1] = g;
      buf[dstIdx + 2] = r;
      buf[dstIdx + 3] = a;

      // Alpha 为 0 时将对应 AND mask bit 置 1
      if (a === 0) {
        const byteIdx = andOffsetBase + y * andRowBytes + (x >> 3);
        const bitMask = 0x80 >> (x & 7);
        buf[byteIdx] |= bitMask;
      }
    }
  }

  return buf;
}

// ============================================================================
// 二、几何距离场（超椭圆 Squircle 底板 + 现代几何 π 符号）
// ============================================================================

/** 点 (px, py) 到线段 (ax, ay)-(bx, by) 的精确欧氏距离 */
function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  let t = lenSq > 0 ? (wx * vx + wy * vy) / lenSq : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return Math.hypot(dx, dy);
}

/** 点 (px, py) 到圆心 (cx, cy)、半径 radius 的右下象限四分之一圆弧（dx >= 0, dy >= 0）的距离 */
function distToQuarterArcBR(px, py, cx, cy, radius) {
  const dx = px - cx;
  const dy = py - cy;
  if (dx >= 0 && dy >= 0) {
    return Math.abs(Math.hypot(dx, dy) - radius);
  }
  // 象限外时退化到两个圆弧端点 (cx + radius, cy) 与 (cx, cy + radius) 的最近距离
  const d1 = Math.hypot(px - (cx + radius), py - cy);
  const d2 = Math.hypot(px - cx, py - (cy + radius));
  return Math.min(d1, d2);
}

/** 点 (px, py) 到圆心 (cx, cy)、半径 radius 的左下象限四分之一圆弧（dx <= 0, dy >= 0）的距离 */
function distToQuarterArcBL(px, py, cx, cy, radius) {
  const dx = px - cx;
  const dy = py - cy;
  if (dx <= 0 && dy >= 0) {
    return Math.abs(Math.hypot(dx, dy) - radius);
  }
  // 象限外时退化到两个圆弧端点 (cx - radius, cy) 与 (cx, cy + radius) 的最近距离
  const d1 = Math.hypot(px - (cx - radius), py - cy);
  const d2 = Math.hypot(px - cx, py - (cy + radius));
  return Math.min(d1, d2);
}

/**
 * 判断归一化坐标 (u, v) ∈ [0, 1]² 是否位于现代几何 `π` 字形内部
 * 对 <=20px 极小图标自动增加微距笔画补偿（Optical Hinting），确保任务栏小图标依然锐利清晰
 */
function isInsidePiGlyph(u, v, targetSize) {
  const hw = targetSize <= 20 ? 0.046 : targetSize <= 32 ? 0.042 : 0.040;

  // 1. 顶部优雅胶囊横梁
  const dTopBar = distToSegment(u, v, 0.266, 0.334, 0.734, 0.334);
  if (dTopBar <= hw) return true;

  // 2. 左支柱（现代几何字体同款微倾直立柱，无生硬内折角，16px~256px 均极度利落）
  const dLeftStem = distToSegment(u, v, 0.396, 0.334, 0.384, 0.682);
  if (dLeftStem <= hw) return true;

  // 3. 右支柱（垂直向下 + 大曲率半径 R=0.056 > hw 的平滑右勾，内外弧均连续顺滑无折痕）
  const dRightStem = distToSegment(u, v, 0.588, 0.334, 0.588, 0.626);
  if (dRightStem <= hw) return true;
  const dRightHookArc = distToQuarterArcBL(u, v, 0.644, 0.626, 0.056);
  if (dRightHookArc <= hw) return true;
  const dRightHookTip = distToSegment(u, v, 0.644, 0.682, 0.654, 0.682);
  if (dRightHookTip <= hw) return true;

  return false;
}

/**
 * 计算超椭圆（Squircle）归一化距离：<= 1.0 表示位于圆角方块内部
 * 指数 n = 4.6 呈现 Apple / Antigravity 级平滑连续曲率圆角
 */
function squircleMetric(u, v) {
  const halfExtent = 0.456; // 留出约 4.4% 现代桌面图标安全边距
  const ax = Math.abs(u - 0.5) / halfExtent;
  const ay = Math.abs(v - 0.5) / halfExtent;
  const n = 4.6;
  return Math.pow(Math.pow(ax, n) + Math.pow(ay, n), 1 / n);
}

/**
 * 采用 5×5 超采样抗锯齿（每像素 25 次采样）渲染指定尺寸的 RGBA 图标图像
 */
function renderPiIconRgba(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const subGrid = 5;
  const totalSamples = subGrid * subGrid;
  // 内侧 1px 微光描边厚度（归一化空间）
  const borderBand = Math.max(1.15 / size, 0.008) / 0.456;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let accumR = 0;
      let accumG = 0;
      let accumB = 0;
      let accumA = 0;

      for (let sy = 0; sy < subGrid; sy++) {
        const v = (y + (sy + 0.5) / subGrid) / size;
        for (let sx = 0; sx < subGrid; sx++) {
          const u = (x + (sx + 0.5) / subGrid) / size;

          const sq = squircleMetric(u, v);
          if (sq > 1.0) {
            continue;
          }

          accumA += 1.0;

          if (isInsidePiGlyph(u, v, size)) {
            // 居中纯白几何 π 符号 (#FFFFFF)
            accumR += 255;
            accumG += 255;
            accumB += 255;
          } else {
            // 深邃曜石黑底板（核心色精准锚定 #18181B，带极其克制的柔和微光）
            const t = Math.max(0, Math.min(1, v));
            let r = 27 - 6 * t; // 顶部 27 -> 中心 24 (#18) -> 底部 21
            let g = 27 - 6 * t; // 顶部 27 -> 中心 24 (#18) -> 底部 21
            let b = 30 - 6 * t; // 顶部 30 -> 中心 27 (#1B) -> 底部 24

            // 内缩微高光环（避开最外圈抗锯齿边缘，使浅色背景下外轮廓锐利纯净无灰边）
            const innerEnd = 1.0 - 0.5 / Math.max(size * 0.456, 8);
            const innerStart = innerEnd - borderBand;
            if (sq >= innerStart && sq <= innerEnd) {
              const rimAlpha = 0.09 * (1 - 0.75 * t);
              r = r * (1 - rimAlpha) + 255 * rimAlpha;
              g = g * (1 - rimAlpha) + 255 * rimAlpha;
              b = b * (1 - rimAlpha) + 255 * rimAlpha;
            }

            accumR += r;
            accumG += g;
            accumB += b;
          }
        }
      }

      const idx = (y * size + x) * 4;
      if (accumA === 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      } else {
        // 还原非预乘直通 RGB 与抗锯齿平滑 Alpha
        rgba[idx] = Math.round(Math.min(255, accumR / accumA));
        rgba[idx + 1] = Math.round(Math.min(255, accumG / accumA));
        rgba[idx + 2] = Math.round(Math.min(255, accumB / accumA));
        rgba[idx + 3] = Math.round((accumA / totalSamples) * 255);
      }
    }
  }

  return rgba;
}

// ============================================================================
// 三、封装多尺寸合法 Windows ICO 容器并写出 build/icon.ico & build/icon.png
// ============================================================================

/**
 * 将多尺寸帧封装为标准 Windows .ico 文件：
 * - 256×256 采用标准 zlib 压缩 RGBA PNG 帧（体积紧凑高清）
 * - 64×64、48×48、32×32、16×16 采用标准 32-bit BGRA DIB 帧（100% 兼容所有 Win32 GDI / 快捷方式 / rcedit）
 */
function buildWindowsIcoBuffer(sizeRgbaEntries) {
  const count = sizeRgbaEntries.length;
  const iconDir = Buffer.alloc(6);
  iconDir.writeUInt16LE(0, 0); // idReserved = 0
  iconDir.writeUInt16LE(1, 2); // idType = 1 (ICO)
  iconDir.writeUInt16LE(count, 4); // idCount

  const dirEntries = Buffer.alloc(16 * count);
  const payloads = [];
  let currentOffset = 6 + 16 * count;

  sizeRgbaEntries.forEach(({ size, rgba }, index) => {
    // 256×256 使用标准 PNG 载荷，其余小尺寸使用兼容性最强的 32-bit DIB（或 >=256 用 PNG）
    const payload =
      size >= 256 ? encodeRgbaToPng(size, size, rgba) : encodeRgbaToIcoDib(size, size, rgba);

    const entryOffset = index * 16;
    dirEntries[entryOffset] = size >= 256 ? 0 : size; // bWidth (256 在 ICO 规范中记为 0)
    dirEntries[entryOffset + 1] = size >= 256 ? 0 : size; // bHeight
    dirEntries[entryOffset + 2] = 0; // bColorCount
    dirEntries[entryOffset + 3] = 0; // bReserved
    dirEntries.writeUInt16LE(1, entryOffset + 4); // wPlanes = 1
    dirEntries.writeUInt16LE(32, entryOffset + 6); // wBitCount = 32 (RGBA)
    dirEntries.writeUInt32LE(payload.length, entryOffset + 8); // dwBytesInRes
    dirEntries.writeUInt32LE(currentOffset, entryOffset + 12); // dwImageOffset

    payloads.push(payload);
    currentOffset += payload.length;
  });

  return Buffer.concat([iconDir, dirEntries, ...payloads]);
}

function main() {
  const buildDir = path.resolve(__dirname, '..', 'build');
  fs.mkdirSync(buildDir, { recursive: true });

  const sizes = [16, 32, 48, 64, 256];
  const renderedEntries = sizes.map((size) => ({
    size,
    rgba: renderPiIconRgba(size),
  }));

  // 1. 生成多尺寸 Windows 原生图标 build/icon.ico
  const icoPath = path.join(buildDir, 'icon.ico');
  const icoBuffer = buildWindowsIcoBuffer(renderedEntries);
  fs.writeFileSync(icoPath, icoBuffer);

  // 2. 生成高清 256×256 标准 RGBA PNG 图标 build/icon.png
  const pngPath = path.join(buildDir, 'icon.png');
  const entry256 = renderedEntries.find((e) => e.size === 256);
  const png256Buffer = encodeRgbaToPng(256, 256, entry256.rgba);
  fs.writeFileSync(pngPath, png256Buffer);

  console.log(
    `[generate-icon] 已生成高清图标:\n` +
      `  - ${icoPath} (${icoBuffer.length} bytes, 尺寸: ${sizes.join('/')})\n` +
      `  - ${pngPath} (${png256Buffer.length} bytes, 256x256 RGBA PNG)`
  );
}

main();
