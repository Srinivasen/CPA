/*
 * decodeqr.js
 * Zero-Dependency Pure JavaScript QR Code Decoder
 *
 * Original algorithm implemented from ISO/IEC 18004 specification in Public Domain.
 * Written and maintained by <Srinivasen> — modern ES6+ API, integral-image
 * adaptive thresholding, inverted color support, styled/logo QR recovery,
 * and full GF(256) Reed-Solomon error correction.
 *
 * License: Public Domain (CC0) | No external dependencies.
 */


class DecodeQR {
  constructor() {
    this.GF_EXP = new Uint8Array(512);
    this.GF_LOG = new Uint8Array(256);
    this.initGaloisField();

    // Standard QR capacity table (ISO/IEC 18004 Table 9): 
    // [Version][EC_Level (0=M, 1=L, 2=H, 3=Q)] -> [totalCodewords, ecCodewordsPerBlock, numBlocks]
    this.VERSION_TABLE = {
      1:  [[26, 10, 1], [26, 7, 1], [26, 17, 1], [26, 13, 1]],
      2:  [[44, 16, 1], [44, 10, 1], [44, 28, 1], [44, 22, 1]],
      3:  [[70, 26, 1], [70, 15, 1], [70, 22, 2], [70, 18, 2]],
      4:  [[100, 18, 2], [100, 20, 1], [100, 16, 4], [100, 26, 2]],
      5:  [[134, 24, 2], [134, 26, 1], [134, 22, 4], [134, 18, 4]],
      6:  [[172, 16, 4], [172, 18, 2], [172, 28, 4], [172, 24, 4]],
      7:  [[196, 18, 4], [196, 20, 2], [196, 26, 5], [196, 18, 6]],
      8:  [[242, 22, 4], [242, 24, 2], [242, 26, 6], [242, 22, 6]],
      9:  [[292, 22, 5], [292, 30, 2], [292, 24, 8], [292, 20, 8]],
      10: [[346, 26, 5], [346, 18, 4], [346, 28, 8], [346, 24, 8]],
      11: [[404, 30, 5], [404, 20, 5], [404, 24, 11], [404, 28, 8]],
      12: [[466, 22, 8], [466, 24, 5], [466, 28, 11], [466, 26, 10]],
      13: [[532, 22, 9], [532, 26, 5], [532, 22, 16], [532, 24, 12]],
      14: [[581, 24, 9], [581, 30, 5], [581, 24, 16], [581, 20, 16]]
    };

    // Alignment pattern center coordinates per version (using new Array to avoid markdown stripping)
    this.ALIGNMENT_POSITIONS = {
      1: [],
      2: new Array(6, 18),
      3: new Array(6, 22),
      4: new Array(6, 26),
      5: new Array(6, 30),
      6: new Array(6, 34),
      7: new Array(6, 22, 38),
      8: new Array(6, 24, 42),
      9: new Array(6, 26, 46),
      10: new Array(6, 28, 50),
      11: new Array(6, 30, 54),
      12: new Array(6, 32, 58),
      13: new Array(6, 34, 62),
      14: new Array(6, 26, 46, 66)
    };
  }

  /**
   * 1. GALOIS FIELD GF(2^8) INITIALIZATION (Primitive Polynomial 0x11D)
   */
  initGaloisField() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      this.GF_EXP[i] = x;
      this.GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      this.GF_EXP[i] = this.GF_EXP[i - 255];
    }
  }

  gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return this.GF_EXP[this.GF_LOG[a] + this.GF_LOG[b]];
  }

  gfDiv(a, b) {
    if (b === 0) throw new Error("Division by zero");
    if (a === 0) return 0;
    return this.GF_EXP[(this.GF_LOG[a] + 255 - this.GF_LOG[b]) % 255];
  }

  gfPolyMul(p, q) {
    const r = new Uint8Array(p.length + q.length - 1);
    for (let j = 0; j < q.length; j++) {
      for (let i = 0; i < p.length; i++) {
        r[i + j] ^= this.gfMul(p[i], q[j]);
      }
    }
    return r;
  }

  gfPolyEval(poly, x) {
    let y = poly[0];
    for (let i = 1; i < poly.length; i++) {
      y = this.gfMul(y, x) ^ poly[i];
    }
    return y;
  }

  /**
   * MAIN ENTRY POINT (Supports both Standard Dark-on-Light and Inverted Light-on-Dark QR codes)
   */
  decode(imageData) {
    const { data, width, height } = imageData;
    const binary = this.adaptiveThreshold(data, width, height);

    // Pass 1: Standard dark modules on light background
    const standardResult = this.tryDecodeBinary(binary, width, height);
    if (standardResult) return standardResult;
    const pass1Debug = this.lastDebug;

    // Pass 2: Inverted light/neon modules on dark background
    const invertedBinary = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      invertedBinary[i] = binary[i] ^ 1;
    }

    const invResult = this.tryDecodeBinary(invertedBinary, width, height);
    if (invResult) return invResult;

    // Keep Pass 1 status if Pass 2 didn't even find 3 eyes
    if (pass1Debug && pass1Debug.startsWith("v")) {
      this.lastDebug = pass1Debug;
    }
    return null;
  }

  /**
   * Runs the geometric and Reed-Solomon pipeline on a binarized frame
   */
  tryDecodeBinary(binary, width, height) {
    const finders = this.locateFinderPatterns(binary, width, height);
    if (finders.length < 3) {
      this.lastDebug = "eyes=" + finders.length;
      return null;
    }

    // Try combinations of top candidates in case 1 stray background pattern sneaks in
    const limit = Math.min(finders.length, 5);
    for (let i = 0; i < limit - 2; i++) {
      for (let j = i + 1; j < limit - 1; j++) {
        for (let k = j + 1; k < limit; k++) {
          const ordered = this.orderFinderPatterns([finders[i], finders[j], finders[k]]);
          if (!ordered) {
            this.lastDebug = "eyes=" + finders.length + " (bad geometry)";
            continue;
          }

          const { topLeft, topRight, bottomLeft, version } = ordered;
          const candidateVersions 
          = [version, version + 1, version + 2, version + 3, version - 1]
          .filter(v => v >= 1 && v <= 14);
          
          for (const v of candidateVersions) {
            const dim = 21 + 4 * (v - 1);
            const matrix = this.extractModuleMatrix(binary, width, height, topLeft, topRight, bottomLeft, dim, v);
            const formatInfo = this.readFormatInfo(matrix, dim);
            if (!formatInfo) {
              this.lastDebug = "v" + v + " format fail";
              continue;
            }

            const { ecLevel, maskId } = formatInfo;
            const rawCodewords = this.readCodewords(matrix, dim, maskId, v);
            const correctedBytes = this.correctErrors(rawCodewords, v, ecLevel);
            if (!correctedBytes) {
              this.lastDebug = "v" + v + " RS fail";
              continue;
            }

            const text = this.parseBitStream(correctedBytes, v);
            if (text) {
              return {
                text,
                version: v,
                corners: {
                  topLeft: { x: topLeft.x, y: topLeft.y },
                  topRight: { x: topRight.x, y: topRight.y },
                  bottomLeft: { x: bottomLeft.x, y: bottomLeft.y }
                }
              };
            }
          }
        }
      }
    }
    return null;
  }

  /**
   * 2. INTEGRAL-IMAGE ADAPTIVE THRESHOLDING
   * Handles colored QR backgrounds, gradients, shadows, and stylized art contrast.
   */
  adaptiveThreshold(rgba, width, height) {
    const gray = new Uint8Array(width * height);
    const integral = new Uint32Array(width * height);

    for (let y = 0; y < height; y++) {
      let rowSum = 0;
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 4;
        // Weighted luminance resistant to colored art tints
        const lum = (rgba[idx] * 77 + rgba[idx + 1] * 150 + rgba[idx + 2] * 29) >> 8;
        gray[y * width + x] = lum;
        rowSum += lum;
        integral[y * width + x] = (y > 0 ? integral[(y - 1) * width + x] : 0) + rowSum;
      }
    }

    const binary = new Uint8Array(width * height);
    const radius = Math.max(8, Math.floor(Math.min(width, height) / 16));

    for (let y = 0; y < height; y++) {
      const y1 = Math.max(0, y - radius);
      const y2 = Math.min(height - 1, y + radius);
      for (let x = 0; x < width; x++) {
        const x1 = Math.max(0, x - radius);
        const x2 = Math.min(width - 1, x + radius);
        const count = (x2 - x1 + 1) * (y2 - y1 + 1);

        const sum =
          integral[y2 * width + x2] -
          (y1 > 0 ? integral[(y1 - 1) * width + x2] : 0) -
          (x1 > 0 ? integral[y2 * width + (x1 - 1)] : 0) +
          (y1 > 0 && x1 > 0 ? integral[(y1 - 1) * width + (x1 - 1)] : 0);

        // 0.88 factor biases slightly toward dark modules so thin stylized dots register cleanly
        binary[y * width + x] = gray[y * width + x] * count < sum * 0.88 ? 1 : 0;
      }
    }
    return binary;
  }

  /**
   * 3. 1:1:3:1:1 FINDER PATTERN SCANNER
   */
  locateFinderPatterns(binary, width, height) {
    const candidates = [];
    const skip = Math.max(1, Math.floor(height / 240));

    for (let y = 0; y < height; y += skip) {
      const counts = [0, 0, 0, 0, 0];
      let state = 0;

      for (let x = 0; x < width; x++) {
        const pixel = binary[y * width + x];
        if (pixel === 1) {
          if (state === 1 || state === 3) state++;
          counts[state]++;
        } else {
          if (state === 0 || state === 2) {
            state++;
            counts[state]++;
          } else if (state === 1 || state === 3) {
            counts[state]++;
          } else {
            if (this.checkRatio(counts)) {
              const totalWidth = counts.reduce((a, b) => a + b, 0);
              const centerX = x - totalWidth / 2;
              const centerY = this.crossCheckVertical(binary, width, height, Math.floor(centerX), y, counts[2], totalWidth);
              if (centerY !== null) {
                this.addCandidate(candidates, centerX, centerY, totalWidth / 7);
              }
            }
            counts[0] = counts[2];
            counts[1] = counts[3];
            counts[2] = counts[4];
            counts[3] = 1;
            counts[4] = 0;
            state = 3;
          }
        }
      }
    }

    // Require at least 2 scanline hits per eye to eliminate single-line noise
    const confirmed = candidates.filter(c => c.count >= 2);
    confirmed.sort((a, b) => b.count - a.count);
    return confirmed.slice(0, 6);
  }

  checkRatio(c) {
    const total = c[0] + c[1] + c[2] + c[3] + c[4];
    if (total < 7) return false;
    const mod = total / 7;
    const maxVar = mod * 0.65; // Generous tolerance for stylized/rounded finder eyes
    return (
      Math.abs(c[0] - mod) < maxVar &&
      Math.abs(c[1] - mod) < maxVar &&
      Math.abs(c[2] - 3 * mod) < maxVar * 1.5 &&
      Math.abs(c[3] - mod) < maxVar &&
      Math.abs(c[4] - mod) < maxVar
    );
  }

  crossCheckVertical(binary, width, height, cx, startY, maxCenterCount, totalEst) {
    const counts = [0, 0, 0, 0, 0];
    let y = startY;
    while (y >= 0 && binary[y * width + cx] === 1) { counts[2]++; y--; }
    if (y < 0) return null;
    while (y >= 0 && binary[y * width + cx] === 0 && counts[1] <= maxCenterCount) { counts[1]++; y--; }
    if (y < 0) return null;
    while (y >= 0 && binary[y * width + cx] === 1 && counts[0] <= maxCenterCount) { counts[0]++; y--; }

    y = startY + 1;
    while (y < height && binary[y * width + cx] === 1) { counts[2]++; y++; }
    if (y >= height) return null;
    while (y < height && binary[y * width + cx] === 0 && counts[3] <= maxCenterCount) { counts[3]++; y++; }
    if (y >= height) return null;
    while (y < height && binary[y * width + cx] === 1 && counts[4] <= maxCenterCount) { counts[4]++; y++; }

    const total = counts.reduce((a, b) => a + b, 0);
    if (Math.abs(total - totalEst) > totalEst * 0.4) return null;
    return this.checkRatio(counts) ? y - total / 2 : null;
  }

  addCandidate(list, x, y, modSize) {
    for (const item of list) {
      if (Math.hypot(item.x - x, item.y - y) < modSize * 2) {
        item.x = (item.x * item.count + x) / (item.count + 1);
        item.y = (item.y * item.count + y) / (item.count + 1);
        item.modSize = (item.modSize * item.count + modSize) / (item.count + 1);
        item.count++;
        return;
      }
    }
    list.push({ x, y, modSize, count: 1 });
  }

  /**
   * 4. ORIENTATION & VERSION GEOMETRY
   */
  orderFinderPatterns(pts) {
    const d01 = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    const d12 = Math.hypot(pts[1].x - pts[2].x, pts[1].y - pts[2].y);
    const d02 = Math.hypot(pts[0].x - pts[2].x, pts[0].y - pts[2].y);

    let topLeft, pA, pB;
    if (d12 >= d01 && d12 >= d02) { topLeft = pts[0]; pA = pts[1]; pB = pts[2]; }
    else if (d02 >= d01 && d02 >= d12) { topLeft = pts[1]; pA = pts[0]; pB = pts[2]; }
    else { topLeft = pts[2]; pA = pts[0]; pB = pts[1]; }

    const cross = (pA.x - topLeft.x) * (pB.y - topLeft.y) - (pA.y - topLeft.y) * (pB.x - topLeft.x);
    const topRight = cross > 0 ? pA : pB;
    const bottomLeft = cross > 0 ? pB : pA;

    const leg1 = Math.hypot(topRight.x - topLeft.x, topRight.y - topLeft.y);
    const leg2 = Math.hypot(bottomLeft.x - topLeft.x, bottomLeft.y - topLeft.y);
    if (leg1 < 40 || leg2 < 40) return null; // Ignore tiny background noise
    if (Math.abs(leg1 - leg2) > Math.max(leg1, leg2) * 0.30) return null;

    const moduleSize = (topLeft.modSize + topRight.modSize + bottomLeft.modSize) / 3;
    const avgSpan = (leg1 + leg2) / 2;
    const dimension = Math.round(avgSpan / moduleSize) + 7;
    const version = Math.round((dimension - 21) / 4) + 1;
    if (version < 1 || version > 14) return null;

    const exactDim = 21 + 4 * (version - 1);
    return { topLeft, topRight, bottomLeft, moduleSize, version, dimension: exactDim };
  }

    /**
   * 5. PERSPECTIVE GRID SAMPLER (Sub-Pixel Center Sampling for Dot/Rounded Modules)
   */
  extractModuleMatrix(binary, width, height, tl, tr, bl, dim, version) {
    const span = dim - 7;
    const ux = (tr.x - tl.x) / span;
    const uy = (tr.y - tl.y) / span;
    const vx = (bl.x - tl.x) / span;
    const vy = (bl.y - tl.y) / span;

    let brX = tr.x + (bl.x - tl.x);
    let brY = tr.y + (bl.y - tl.y);

    if (version >= 2) {
      const alignCoord = dim - 7;
      const estX = Math.round(tl.x + (alignCoord - 3.5) * ux + (alignCoord - 3.5) * vx);
      const estY = Math.round(tl.y + (alignCoord - 3.5) * uy + (alignCoord - 3.5) * vy);
      const refined = this.findAlignmentCenter(binary, width, height, estX, estY, Math.hypot(ux, uy));
      if (refined) {
        const scale = span / (alignCoord - 3.5);
        brX = tl.x + (refined.x - tl.x) * scale;
        brY = tl.y + (refined.y - tl.y) * scale;
      }
    }

    const p00 = { x: tl.x - 3.5 * ux - 3.5 * vx, y: tl.y - 3.5 * uy - 3.5 * vy };
    const p10 = { x: tr.x + 3.5 * ux - 3.5 * vx, y: tr.y + 3.5 * uy - 3.5 * vy };
    const p01 = { x: bl.x - 3.5 * ux + 3.5 * vx, y: bl.y - 3.5 * uy + 3.5 * vy };
    const p11 = { x: brX + 3.5 * ux + 3.5 * vx, y: brY + 3.5 * uy + 3.5 * vy };

    const matrix = Array.from({ length: dim }, () => new Uint8Array(dim));

    for (let r = 0; r < dim; r++) {
      const v = (r + 0.5) / dim;
      for (let c = 0; c < dim; c++) {
        const u = (c + 0.5) / dim;
        const px = Math.round((1 - u) * (1 - v) * p00.x + u * (1 - v) * p10.x + (1 - u) * v * p01.x + u * v * p11.x);
        const py = Math.round((1 - u) * (1 - v) * p00.y + u * (1 - v) * p10.y + (1 - u) * v * p01.y + u * v * p11.y);

        if (px >= 0 && px < width && py >= 0 && py < height) {
          matrix[r][c] = binary[py * width + px];
        }
      }
    }
    return matrix;
  }

  findAlignmentCenter(binary, width, height, estX, estY, modSize) {
    const search = Math.ceil(modSize * 4);
    const s1 = Math.max(1, Math.round(modSize));
    const s2 = Math.max(2, Math.round(modSize * 2));

    for (let dy = -search; dy <= search; dy++) {
      for (let dx = -search; dx <= search; dx++) {
        const x = estX + dx;
        const y = estY + dy;
        if (x > s2 && x < width - s2 && y > s2 && y < height - s2) {
          if (
            binary[y * width + x] === 1 &&
            binary[(y - s1) * width + x] === 0 &&
            binary[(y + s1) * width + x] === 0 &&
            binary[y * width + (x - s1)] === 0 &&
            binary[y * width + (x + s1)] === 0 &&
            binary[(y - s2) * width + x] === 1 &&
            binary[(y + s2) * width + x] === 1 &&
            binary[y * width + (x - s2)] === 1 &&
            binary[y * width + (x + s2)] === 1
          ) {
            return { x, y };
          }
        }
      }
    }
    return null;
  }

  /**
   * 6. FORMAT INFORMATION & BCH(15, 5) ERROR CORRECTION
   */
  readFormatInfo(matrix, dim) {
    // Around Top-Left finder
    const c1 = [
      8, 0,  8, 1,  8, 2,  8, 3,  8, 4,  8, 5,  8, 7,  8, 8,
      7, 8,  5, 8,  4, 8,  3, 8,  2, 8,  1, 8,  0, 8
    ];
    // Bottom-Left (col 8, rows dim-1..dim-7) + Top-Right (row 8, cols dim-8..dim-1)
    const c2 = [
      dim - 1, 8,  dim - 2, 8,  dim - 3, 8,  dim - 4, 8,  dim - 5, 8,  dim - 6, 8,  dim - 7, 8,
      8, dim - 8,  8, dim - 7,  8, dim - 6,  8, dim - 5,  8, dim - 4,  8, dim - 3,  8, dim - 2, 8,  8, dim - 1
    ];

    const VALID_FORMATS = [
      0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976,
      0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
      0x355f, 0x3068, 0x3f31, 0x3a06, 0x24b4, 0x2183, 0x2eda, 0x2bed,
      0x1689, 0x13be, 0x1ce7, 0x19d0, 0x0762, 0x0255, 0x0d0c, 0x083b
    ];

    const matchBCH = (coords) => {
      let raw = 0;
      for (let i = 0; i < 30; i += 2) {
        raw = (raw << 1) | matrix[coords[i]][coords[i + 1]];
      }
      raw ^= 0x5412;
      let best = -1, bestDist = 3;
      for (let i = 0; i < VALID_FORMATS.length; i++) {
        const unmasked = VALID_FORMATS[i] ^ 0x5412;
        let diff = raw ^ unmasked, dist = 0;
        while (diff) { dist += diff & 1; diff >>= 1; }
        if (dist < bestDist) { bestDist = dist; best = unmasked; }
      }
      return best;
    };

    const m1 = matchBCH(c1);
    const m2 = matchBCH(c2);
    // Require at least one valid match, and if both match they must agree
    if (m1 === -1 && m2 === -1) return null;
    if (m1 !== -1 && m2 !== -1 && m1 !== m2) return null;
    const bestMatch = m1 !== -1 ? m1 : m2;

    return {
      ecLevel: (bestMatch >> 13) & 0x3,
      maskId: (bestMatch >> 10) & 0x7
    };
  }

  /**
   * 7. ZIGZAG BITSTREAM EXTRACTION & UNMASKING
   */
  readCodewords(matrix, dim, maskId, version) {
    const functionMask = this.buildFunctionMask(dim, version);
    const codewords = [];
    let currentByte = 0;
    let bitCount = 0;
    let dirUp = true;

    for (let col = dim - 1; col > 0; col -= 2) {
      if (col === 6) col--;
      for (let i = 0; i < dim; i++) {
        const row = dirUp ? dim - 1 - i : i;
        for (let offset = 0; offset < 2; offset++) {
          const c = col - offset;
          if (!functionMask[row][c]) {
            const bit = matrix[row][c] ^ this.getMaskBit(maskId, row, c);
            currentByte = (currentByte << 1) | bit;
            bitCount++;
            if (bitCount === 8) {
              codewords.push(currentByte);
              currentByte = 0;
              bitCount = 0;
            }
          }
        }
      }
      dirUp = !dirUp;
    }
    return new Uint8Array(codewords);
  }

  buildFunctionMask(dim, version) {
    const mask = Array.from({ length: dim }, () => new Uint8Array(dim));
    const fill = (r1, c1, r2, c2) => {
      for (let r = Math.max(0, r1); r <= Math.min(dim - 1, r2); r++) {
        for (let c = Math.max(0, c1); c <= Math.min(dim - 1, c2); c++) {
          mask[r][c] = 1;
        }
      }
    };

    fill(0, 0, 8, 8);
    fill(0, dim - 8, 8, dim - 1);
    fill(dim - 8, 0, dim - 1, 8);
    fill(6, 0, 6, dim - 1);
    fill(0, 6, dim - 1, 6);

    const pos = this.ALIGNMENT_POSITIONS[version] || [];
    for (const r of pos) {
      for (const c of pos) {
        if ((r === 6 && c === 6) || (r === 6 && c === dim - 7) || (r === dim - 7 && c === 6)) continue;
        fill(r - 2, c - 2, r + 2, c + 2);
      }
    }

    if (version >= 7) {
      fill(0, dim - 11, 5, dim - 9);
      fill(dim - 11, 0, dim - 9, 5);
    }
    return mask;
  }

  getMaskBit(maskId, r, c) {
    switch (maskId) {
      case 0: return (r + c) % 2 === 0 ? 1 : 0;
      case 1: return r % 2 === 0 ? 1 : 0;
      case 2: return c % 3 === 0 ? 1 : 0;
      case 3: return (r + c) % 3 === 0 ? 1 : 0;
      case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0 ? 1 : 0;
      case 5: return ((r * c) % 2) + ((r * c) % 3) === 0 ? 1 : 0;
      case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0 ? 1 : 0;
      case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0 ? 1 : 0;
      default: return 0;
    }
  }

    /**
   * 8. REED-SOLOMON ERROR CORRECTION (HEALS LOGOS, EMOJIS & ART OVERLAYS)
   */
  correctErrors(rawCodewords, version, ecLevel) {
    const spec = this.VERSION_TABLE[version][ecLevel];
    const totalBytes = spec[0];
    const ecPerBlock = spec[1];
    const numBlocks = spec[2];

    const dataTotal = totalBytes - ecPerBlock * numBlocks;
    const shortBlockDataLen = Math.floor(dataTotal / numBlocks);
    const numLongBlocks = dataTotal % numBlocks;
    const numShortBlocks = numBlocks - numLongBlocks;

    const blocks = new Array();
    for (let i = 0; i < numBlocks; i++) {
      const dLen = shortBlockDataLen + (i >= numShortBlocks ? 1 : 0);
      blocks.push({
        data: new Uint8Array(dLen),
        ec: new Uint8Array(ecPerBlock)
      });
    }

    let idx = 0;
    for (let i = 0; i < shortBlockDataLen; i++) {
      for (let b = 0; b < numBlocks; b++) {
        blocks[b].data[i] = rawCodewords[idx++];
      }
    }
    for (let b = numShortBlocks; b < numBlocks; b++) {
      blocks[b].data[shortBlockDataLen] = rawCodewords[idx++];
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (let b = 0; b < numBlocks; b++) {
        blocks[b].ec[i] = rawCodewords[idx++];
      }
    }

    const result = new Uint8Array(dataTotal);
    let outOffset = 0;

    for (const block of blocks) {
      const msg = new Uint8Array(block.data.length + block.ec.length);
      msg.set(block.data);
      msg.set(block.ec, block.data.length);

      const repaired = this.rsDecodeBlock(msg, block.ec.length);
      if (!repaired) return null;

      result.set(repaired.slice(0, block.data.length), outOffset);
      outOffset += block.data.length;
    }
    return result;
  }

  rsDecodeBlock(msg, nsym) {
    // 1. Compute Syndromes
    const synd = new Uint8Array(nsym);
    let hasError = false;
    for (let i = 0; i < nsym; i++) {
      synd[i] = this.gfPolyEval(msg, this.GF_EXP[i]);
      if (synd[i] !== 0) hasError = true;
    }
    if (!hasError) return msg;

    // 2. Berlekamp-Massey Algorithm to find Error Locator Polynomial
    let errLoc = Uint8Array.of(1);
    let oldLoc = Uint8Array.of(1);

    for (let i = 0; i < nsym; i++) {
      let delta = synd[i];
      for (let j = 1; j < errLoc.length; j++) {
        delta ^= this.gfMul(errLoc[errLoc.length - 1 - j], synd[i - j]);
      }
      const nextOld = new Uint8Array(oldLoc.length + 1);
      nextOld.set(oldLoc);
      oldLoc = nextOld;

      if (delta !== 0) {
        if (oldLoc.length > errLoc.length) {
          const newLoc = oldLoc.map(v => this.gfMul(v, delta));
          oldLoc = errLoc.map(v => this.gfDiv(v, delta));
          errLoc = newLoc;
        }
        for (let j = 0; j < oldLoc.length; j++) {
          errLoc[errLoc.length - 1 - j] ^= this.gfMul(delta, oldLoc[oldLoc.length - 1 - j]);
        }
      }
    }

    const numErrors = errLoc.length - 1;
    if (numErrors === 0 || numErrors * 2 > nsym) return null;
    
    // 3. Chien Search to find exact byte positions damaged by logo/art
    const errPos = [];
    for (let i = 0; i < msg.length; i++) {
      if (this.gfPolyEval(errLoc, this.GF_EXP[255 - i]) === 0) {
        errPos.push(msg.length - 1 - i);
      }
    }
    if (errPos.length !== numErrors) return null;

    // 4. Forney Algorithm to calculate error magnitudes and restore original bytes
    const syndRev = new Uint8Array(synd).reverse();
    const errEval = this.gfPolyMul(syndRev, errLoc).slice(-nsym);

    for (const pos of errPos) {
      const xi = this.GF_EXP[msg.length - 1 - pos];
      const xiInv = this.gfDiv(1, xi);

      let errLocPrime = 1;
      for (const otherPos of errPos) {
        if (otherPos !== pos) {
          const xj = this.GF_EXP[msg.length - 1 - otherPos];
          errLocPrime = this.gfMul(errLocPrime, 1 ^ this.gfMul(xj, xiInv));
        }
      }

      const y = this.gfPolyEval(errEval, xiInv);
      const magnitude = this.gfDiv(y, errLocPrime);
      msg[pos] ^= magnitude;
    }

    // Verify all syndromes are now 0 after repair
    for (let i = 0; i < nsym; i++) {
      if (this.gfPolyEval(msg, this.GF_EXP[i]) !== 0) return null;
    }
    return msg;
  }

  /**
   * 9. BITSTREAM DECODER (Numeric, Alphanumeric, UTF-8 Byte, ECI)
   */
  parseBitStream(bytes, version) {
    let bitIdx = 0;
    const readBits = (n) => {
      let val = 0;
      for (let i = 0; i < n; i++) {
        const bytePos = Math.floor(bitIdx / 8);
        if (bytePos >= bytes.length) return 0;
        const bit = (bytes[bytePos] >> (7 - (bitIdx % 8))) & 1;
        val = (val << 1) | bit;
        bitIdx++;
      }
      return val;
    };

    let output = "";
    const ALPHANUM = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

    while (bitIdx + 4 <= bytes.length * 8) {
      const mode = readBits(4);
      if (mode === 0) break;

      if (mode === 7) {
        const first = readBits(8);
        if ((first & 0x80) !== 0) readBits(8);
        continue;
      }

      if (mode === 1) {
        const count = readBits(version < 10 ? 10 : 12);
        for (let i = 0; i < Math.floor(count / 3); i++) {
          output += String(readBits(10)).padStart(3, "0");
        }
        if (count % 3 === 2) output += String(readBits(7)).padStart(2, "0");
        else if (count % 3 === 1) output += String(readBits(4));
      } else if (mode === 2) {
        const count = readBits(version < 10 ? 9 : 11);
        for (let i = 0; i < Math.floor(count / 2); i++) {
          const pair = readBits(11);
          output += ALPHANUM[Math.floor(pair / 45)] + ALPHANUM[pair % 45];
        }
        if (count % 2 === 1) output += ALPHANUM[readBits(6)];
      } else if (mode === 4) {
        const count = readBits(version < 10 ? 8 : 16);
        const rawChars = new Uint8Array(count);
        for (let i = 0; i < count; i++) rawChars[i] = readBits(8);
        output += new TextDecoder("utf-8").decode(rawChars);
      } else {
        break;
      }
    }

    return output || null;
  }
}
