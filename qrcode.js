/*
 * qrcode.js
 * Lightweight QR Code Generator
 *
 * Original algorithm available in CC0 / Public Domain.
 * Edited and updated by <Srinivasen D> — modern ES6+ API, multi-segment
 * compression, auto-boost ECC, UTF-8 support, and SVG/PNG rendering.
 *
 * License: Public Domain (CC0) | No external dependencies.
 */

(function (root, factory) {
    if (typeof module === "object" && module.exports) {
        module.exports = factory();
    } else {
        root.QRCode = factory();
    }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {

    "use strict";

    const MODES = {
        numeric: 1,
        alphanumeric: 2,
        octet: 4
    };

    const ECC = {
        L: 1,
        M: 0,
        Q: 3,
        H: 2
    };

    const ALPHANUMERIC =
        "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

    const VERSIONS = [
        null,
        [[10,7,17,13],[1,1,1,1],[]],
        [[16,10,28,22],[1,1,1,1],[4,16]],
        [[26,15,22,18],[1,1,2,2],[4,20]],
        [[18,20,16,26],[2,1,4,2],[4,24]],
        [[24,26,22,18],[2,1,4,4],[4,28]],
        [[16,18,28,24],[4,2,4,4],[4,32]],
        [[18,20,26,18],[4,2,5,6],[4,20,36]],
        [[22,24,26,22],[4,2,6,6],[4,22,40]],
        [[22,30,24,20],[5,2,8,8],[4,24,44]],
        [[26,18,28,24],[5,4,8,8],[4,26,48]],
        [[30,20,24,28],[5,4,11,8],[4,28,52]],
        [[22,24,28,26],[8,4,11,10],[4,30,56]],
        [[22,26,22,24],[9,4,16,12],[4,32,60]],
        [[24,30,24,20],[9,4,16,16],[4,24,44,64]],
        [[24,22,24,30],[10,6,18,12],[4,24,46,68]],
        [[28,24,30,24],[10,6,16,17],[4,24,48,72]],
        [[28,28,28,28],[11,6,19,16],[4,28,52,76]],
        [[26,30,28,28],[13,6,21,18],[4,28,54,80]],
        [[26,28,26,26],[14,7,25,21],[4,28,56,84]],
        [[26,28,28,30],[16,8,25,20],[4,32,60,88]],
        [[26,28,30,28],[17,8,25,23],[4,26,48,70,92]],
        [[28,28,24,30],[17,9,34,23],[4,24,48,72,96]],
        [[28,30,30,30],[18,9,30,25],[4,28,52,76,100]],
        [[28,30,30,30],[20,10,32,27],[4,26,52,78,104]],
        [[28,26,30,30],[21,12,35,29],[4,30,56,82,108]],
        [[28,28,30,28],[23,12,37,34],[4,28,56,84,112]],
        [[28,30,30,30],[25,12,40,34],[4,32,60,88,116]],
        [[28,30,30,30],[26,13,42,35],[4,24,48,72,96,120]],
        [[28,30,30,30],[28,14,45,38],[4,28,52,76,100,124]],
        [[28,30,30,30],[29,15,48,40],[4,24,50,76,102,128]],
        [[28,30,30,30],[31,16,51,43],[4,28,54,80,106,132]],
        [[28,30,30,30],[33,17,54,45],[4,32,58,84,110,136]],
        [[28,30,30,30],[35,18,57,48],[4,28,56,84,112,140]],
        [[28,30,30,30],[37,19,60,51],[4,32,60,88,116,144]],
        [[28,30,30,30],[38,19,63,53],[4,28,52,76,100,124,148]],
        [[28,30,30,30],[40,20,66,56],[4,22,48,74,100,126,152]],
        [[28,30,30,30],[43,21,70,59],[4,26,52,78,104,130,156]],
        [[28,30,30,30],[45,22,74,62],[4,30,56,82,108,134,160]],
        [[28,30,30,30],[47,24,77,65],[4,24,52,80,108,136,164]],
        [[28,30,30,30],[49,25,81,68],[4,28,56,84,112,140,168]]
    ];

    const GF_MAP = [];
    const GF_INVMAP = new Array(256).fill(-1);

    for (let i = 0, v = 1; i < 255; i++) {
        GF_MAP.push(v);
        GF_INVMAP[v] = i;
        v = (v * 2) ^ (v >= 128 ? 0x11d : 0);
    }

    const GENPOLY = [[]];

    for (let i = 0; i < 30; i++) {
        const prev = GENPOLY[i];
        const poly = [];

        for (let j = 0; j <= i; j++) {
            const a = j < i ? GF_MAP[prev[j]] : 0;
            const b = GF_MAP[(i + (prev[j - 1] || 0)) % 255];

            poly.push(GF_INVMAP[a ^ b]);
        }

        GENPOLY.push(poly);
    }

    const MASKS = [
        (i,j) => (i+j)%2 === 0,
        (i,j) => i%2 === 0,
        (i,j) => j%3 === 0,
        (i,j) => (i+j)%3 === 0,
        (i,j) => (Math.floor(i/2)+Math.floor(j/3))%2 === 0,
        (i,j) => (i*j)%2+(i*j)%3 === 0,
        (i,j) => ((i*j)%2+(i*j)%3)%2 === 0,
        (i,j) => ((i+j)%2+(i*j)%3)%2 === 0
    ];

    function qrSize(version) {
        return version * 4 + 17;
    }

    function needsVersionInfo(version) {
        return version > 6;
    }

    function fullBits(version) {
        const v = VERSIONS[version];
        let bits = 16 * version * version + 128 * version + 64;

        if (needsVersionInfo(version)) bits -= 36;

        if (v[2].length) {
            const m = v[2].length;
            bits -= 25*m*m - 10*m - 55;
        }

        return bits;
    }

    function dataBits(version, ecc) {
        const v = VERSIONS[version];

        return (fullBits(version) & ~7) -
            8 * v[0][ecc] * v[1][ecc];
    }

    function lengthBits(version, mode) {
        if (mode === 1)
            return version < 10 ? 10 : version < 27 ? 12 : 14;

        if (mode === 2)
            return version < 10 ? 9 : version < 27 ? 11 : 13;

        return version < 10 ? 8 : 16;
    }

    // Convert input into UTF-8 bytes.
    function toUTF8(data) {
        if (typeof TextEncoder !== "undefined") {
            return Array.from(new TextEncoder().encode(data));
        }

        // Browser fallback.
        const encoded = unescape(encodeURIComponent(data));
        return Array.from(encoded, c => c.charCodeAt(0));
    }

    function validateData(mode, data) {
        if (mode === MODES.numeric) {
            const value = String(data);

            if (!/^\d*$/.test(value))
                throw new Error("Invalid numeric data.");

            return value;
        }

        if (mode === MODES.alphanumeric) {
            const value = String(data).toUpperCase();

            if (!/^[0-9A-Z $%*+\-./:]*$/.test(value))
                throw new Error("Invalid alphanumeric data.");

            return value;
        }

        if (mode === MODES.octet) {
            if (typeof data === "string")
                return toUTF8(data);

            if (Array.isArray(data) ||
                (data instanceof Uint8Array)) {
                return Array.from(data);
            }

            throw new Error("Invalid byte data.");
        }

        throw new Error("Unsupported encoding mode.");
    }

    // Calculate exact bit cost for a single segment at a given QR version.
    function segmentBits(version, mode, length) {
        const header = 4 + lengthBits(version, mode);

        if (mode === MODES.numeric) {
            return header + Math.floor(length / 3) * 10 +
                (length % 3 === 2 ? 7 : length % 3 === 1 ? 4 : 0);
        }

        if (mode === MODES.alphanumeric) {
            return header + Math.floor(length / 2) * 11 +
                (length % 2 === 1 ? 6 : 0);
        }

        return header + length * 8;
    }

    // Calculate total bit cost across an array of segments.
    function totalSegmentsBits(version, segments) {
        let total = 0;

        for (const seg of segments) {
            const ccbits = lengthBits(version, seg.mode);

            if (seg.data.length >= (1 << ccbits)) {
                return Infinity;
            }

            total += segmentBits(version, seg.mode, seg.data.length);
        }

        return total;
    }

    // Find the bit-optimal sequence of Numeric, Alphanumeric, and Byte segments.
    function buildOptimalSegments(text, version) {
        if (text.length === 0) return [];

        const chars = Array.from(text);
        const n = chars.length;
        const charModes = chars.map(ch => ({
            isNum: /^\d$/.test(ch),
            isAlpha: /^[0-9A-Z $%*+\-./:]$/.test(ch),
            bytes: toUTF8(ch)
        }));

        const modeList = [MODES.numeric, MODES.alphanumeric, MODES.octet];
        const table = Array.from({ length: n }, () => ({
            [MODES.numeric]: { cost: Infinity, runLen: 0, split: true, prevMode: null },
            [MODES.alphanumeric]: { cost: Infinity, runLen: 0, split: true, prevMode: null },
            [MODES.octet]: { cost: Infinity, runLen: 0, split: true, prevMode: null }
        }));

        for (let i = 0; i < n; i++) {
            const info = charModes[i];

            for (const m of modeList) {
                if (m === MODES.numeric && !info.isNum) continue;
                if (m === MODES.alphanumeric && !info.isAlpha) continue;

                const unitLen = m === MODES.octet ? info.bytes.length : 1;

                // Option 1: Start a new segment.
                let minPrevCost = i === 0 ? 0 : Infinity;
                let minPrevMode = null;

                if (i > 0) {
                    for (const pm of modeList) {
                        if (table[i - 1][pm].cost < minPrevCost) {
                            minPrevCost = table[i - 1][pm].cost;
                            minPrevMode = pm;
                        }
                    }
                }

                if (minPrevCost < Infinity) {
                    const cost = minPrevCost + segmentBits(version, m, unitLen);

                    if (cost < table[i][m].cost) {
                        table[i][m] = {
                            cost,
                            runLen: unitLen,
                            split: true,
                            prevMode: minPrevMode
                        };
                    }
                }

                // Option 2: Extend existing segment of the same mode.
                if (i > 0 && table[i - 1][m].cost < Infinity) {
                    const prevLen = table[i - 1][m].runLen;
                    const newLen = prevLen + unitLen;
                    const cost = table[i - 1][m].cost +
                        (segmentBits(version, m, newLen) - segmentBits(version, m, prevLen));

                    if (cost < table[i][m].cost) {
                        table[i][m] = {
                            cost,
                            runLen: newLen,
                            split: false,
                            prevMode: m
                        };
                    }
                }
            }
        }

        let curMode = MODES.octet;

        for (const m of modeList) {
            if (table[n - 1][m].cost < table[n - 1][curMode].cost) {
                curMode = m;
            }
        }

        const segments = [];

        let acc = [];
        
        for (let i = n - 1; i >= 0; i--) {
            const step = table[i][curMode];
            if (curMode === MODES.octet) {
                acc.unshift(...charModes[i].bytes);
            } else {
                acc.unshift(chars[i]);
            }
            if (step.split || i === 0) {
                segments.unshift({
                    mode: curMode,
                    data: curMode === MODES.octet ? acc : acc.join("")
                });
                acc = [];
            }
            curMode = step.prevMode;
        }
        return segments;
    }

    function encodeSegments(version, segments, maxLength) {
        const buffer = [];
        let bits = 0;
        let remaining = 8;

        function pack(value, count) {
            while (count > 0) {
                const take = Math.min(count, remaining);
                const shift = count - take;

                bits |= ((value >> shift) & ((1 << take) - 1))
                    << (remaining - take);

                count -= take;
                remaining -= take;

                if (remaining === 0) {
                    buffer.push(bits);
                    bits = 0;
                    remaining = 8;
                }
            }
        }

        for (const seg of segments) {
            const { mode, data } = seg;

            pack(mode, 4);
            pack(data.length, lengthBits(version, mode));

            if (mode === MODES.numeric) {
                for (let i = 0; i < data.length; i += 3) {
                    const chunk = data.substring(i, i + 3);
                    pack(Number(chunk), chunk.length === 3 ? 10 :
                        chunk.length === 2 ? 7 : 4);
                }
            } else if (mode === MODES.alphanumeric) {
                for (let i = 0; i + 1 < data.length; i += 2) {
                    const value =
                        ALPHANUMERIC.indexOf(data[i]) * 45 +
                        ALPHANUMERIC.indexOf(data[i + 1]);

                    pack(value, 11);
                }

                if (data.length % 2) {
                    pack(ALPHANUMERIC.indexOf(data[data.length - 1]), 6);
                }
            } else {
                for (const byte of data) {
                    pack(byte, 8);
                }
            }
        }

        // Terminator (up to 4 zero bits, capped at remaining capacity).
        const maxBits = maxLength * 8;
        const usedBits = buffer.length * 8 + (8 - remaining);
        pack(0, Math.min(4, maxBits - usedBits));

        if (remaining < 8) {
            buffer.push(bits);
        }

        // Padding codewords.
        while (buffer.length < maxLength) {
            buffer.push(buffer.length % 2 ? 0x11 : 0xec);
        }

        return buffer.slice(0, maxLength);
    }

    // Reed-Solomon error correction.
    function calculateECC(data, generator) {
        const result = data.concat(
            new Array(generator.length).fill(0)
        );

        for (let i = 0; i < data.length; i++) {
            const factor = GF_INVMAP[result[i]];

            if (factor < 0) continue;

            for (let j = 0; j < generator.length; j++) {
                result[i + j + 1] ^=
                    GF_MAP[(factor + generator[j]) % 255];
            }
        }

        return result.slice(data.length);
    }

    // Divide data into blocks and interleave ECC.
    function addECC(data, blockCount, generator) {
        const blockSize = Math.floor(data.length / blockCount);
        const shortBlocks = blockCount - data.length % blockCount;

        const blocks = [];
        const eccBlocks = [];

        let offset = 0;

        for (let i = 0; i < blockCount; i++) {
            const size = blockSize + (i >= shortBlocks ? 1 : 0);

            const block = data.slice(offset, offset + size);
            offset += size;

            blocks.push(block);
            eccBlocks.push(calculateECC(block, generator));
        }

        const result = [];

        // Interleave data bytes.
        for (let i = 0; i <= blockSize; i++) {
            for (let j = 0; j < blockCount; j++) {
                if (i < blocks[j].length) {
                    result.push(blocks[j][i]);
                }
            }
        }

        // Interleave ECC bytes.
        for (let i = 0; i < generator.length; i++) {
            for (let j = 0; j < blockCount; j++) {
                result.push(eccBlocks[j][i]);
            }
        }

        return result;
    }

    // BCH error correction used for QR format/version information.
    function addBCH(value, degree, polynomial, shift) {
        let result = value << shift;

        for (let i = degree - 1; i >= 0; i--) {
            if ((result >> (shift + i)) & 1) {
                result ^= polynomial << i;
            }
        }

        return (value << shift) | result;
    }

    // Create QR base matrix.
    function createMatrix(version) {
        const size = qrSize(version);
        const matrix = Array.from(
            { length: size },
            () => new Array(size).fill(null)
        );

        const reserved = Array.from(
            { length: size },
            () => new Array(size).fill(false)
        );

        function draw(y, x, h, w, rows) {
            for (let i = 0; i < h; i++) {
                for (let j = 0; j < w; j++) {
                    matrix[y+i][x+j] = (rows[i] >> j) & 1;
                    reserved[y+i][x+j] = true;
                }
            }
        }

        // Finder patterns and reserved format areas.
        draw(0, 0, 9, 9, [
            0x7f, 0x41, 0x5d, 0x5d, 0x5d,
            0x41, 0x17f, 0x00, 0x40
        ]);

        draw(size-8, 0, 8, 9, [
            0x100, 0x7f, 0x41, 0x5d,
            0x5d, 0x5d, 0x41, 0x7f
        ]);

        draw(0, size-8, 9, 8, [
            0xfe, 0x82, 0xba, 0xba, 0xba,
            0x82, 0xfe, 0x00, 0x00
        ]);

        // Timing patterns.
        for (let i = 9; i < size-8; i++) {
            matrix[6][i] = matrix[i][6] = (~i) & 1;
            reserved[6][i] = reserved[i][6] = true;
        }

        // Alignment patterns.
        const aligns = VERSIONS[version][2];
        const count = aligns.length;

        for (let i = 0; i < count; i++) {
            const min = (i === 0 || i === count-1) ? 1 : 0;
            const max = i === 0 ? count-1 : count;

            for (let j = min; j < max; j++) {
                draw(aligns[i], aligns[j], 5, 5, [
                    0x1f, 0x11, 0x15, 0x11, 0x1f
                ]);
            }
        }

        // Version information.
        if (needsVersionInfo(version)) {
            const code = addBCH(version, 6, 0x1f25, 12);
            let k = 0;

            for (let i = 0; i < 6; i++) {
                for (let j = 0; j < 3; j++) {
                    const bit = (code >> k++) & 1;

                    matrix[i][size-11+j] = bit;
                    matrix[size-11+j][i] = bit;

                    reserved[i][size-11+j] = true;
                    reserved[size-11+j][i] = true;
                }
            }
        }

        return { matrix, reserved };
    }

    // Insert encoded data into matrix.
    function insertData(matrix, reserved, data) {
        const size = matrix.length;

        let bit = 0;
        let direction = -1;

        for (let col = size-1; col >= 0; col -= 2) {
            if (col === 6) col--;

            let row = direction < 0 ? size-1 : 0;

            for (let i = 0; i < size; i++) {
                for (let j = col; j > col-2; j--) {
                    if (!reserved[row][j]) {
                        matrix[row][j] =
                            ((data[bit >> 3] || 0) >> (~bit & 7)) & 1;
                        bit++;
                    }
                }

                row += direction;
            }

            direction = -direction;
        }

        return matrix;
    }

    // Apply QR mask.
    function applyMask(matrix, reserved, mask) {
        const size = matrix.length;
        const maskFunction = MASKS[mask];

        for (let i = 0; i < size; i++) {
            for (let j = 0; j < size; j++) {
                if (!reserved[i][j]) {
                    matrix[i][j] ^= Number(maskFunction(i, j));
                }
            }
        }
    }

    // Add format information.
    function addFormatInfo(matrix, ecc, mask) {
        const size = matrix.length;

        const code =
            addBCH((ecc << 3) | mask, 5, 0x537, 10) ^ 0x5412;

        const rows = [
            0,1,2,3,4,5,7,8,
            size-7,size-6,size-5,size-4,
            size-3,size-2,size-1
        ];

        const cols = [
            size-1,size-2,size-3,size-4,
            size-5,size-6,size-7,size-8,
            7,5,4,3,2,1,0
        ];

        for (let i = 0; i < 15; i++) {
            const bit = (code >> i) & 1;

            matrix[rows[i]][8] = bit;
            matrix[8][cols[i]] = bit;
        }

        return matrix;
    }

    // Evaluate matrix to choose the best mask.
    function evaluateMatrix(matrix) {
        const size = matrix.length;
        let score = 0;
        let black = 0;

        function evaluateGroups(groups) {
            let points = 0;

            for (const n of groups) {
                if (n >= 5) points += 3 + n - 5;
            }

            for (let i = 5; i < groups.length; i += 2) {
                const p = groups[i];

                if (
                    groups[i-1] === p &&
                    groups[i-2] === 3*p &&
                    groups[i-3] === p &&
                    groups[i-4] === p &&
                    (groups[i-5] >= 4*p ||
                     groups[i+1] >= 4*p)
                ) {
                    points += 40;
                }
            }

            return points;
        }

        function evaluateLine(getValue) {
            const groups = [0];
            let position = 0;

            while (position < size) {
                let count = 0;

                while (position < size && getValue(position) === 1) {
                    count++;
                    position++;
                }

                groups.push(count);
                count = 0;

                while (position < size && getValue(position) === 0) {
                    count++;
                    position++;
                }

                groups.push(count);
            }

            return evaluateGroups(groups);
        }

        for (let i = 0; i < size; i++) {
            score += evaluateLine(j => matrix[i][j]);
            score += evaluateLine(j => matrix[j][i]);

            for (let j = 0; j < size; j++) {
                black += matrix[i][j];

                if (
                    i < size-1 &&
                    j < size-1 &&
                    matrix[i][j] === matrix[i][j+1] &&
                    matrix[i][j] === matrix[i+1][j] &&
                    matrix[i][j] === matrix[i+1][j+1]
                ) {
                    score += 3;
                }
            }
        }

        score += 10 * Math.floor(
            Math.abs(black / (size*size) - 0.5) / 0.05
        );

        return score;
    }

    // Generate complete QR matrix from encoded segments.
    function buildQR(segments, version, ecc, mask) {
        const versionInfo = VERSIONS[version];

        const buffer = encodeSegments(
            version,
            segments,
            dataBits(version, ecc) >> 3
        );

        const encoded = addECC(
            buffer,
            versionInfo[1][ecc],
            GENPOLY[versionInfo[0][ecc]]
        );

        const result = createMatrix(version);
        const matrix = result.matrix;
        const reserved = result.reserved;

        insertData(matrix, reserved, encoded);

        if (mask === -1) {
            let bestMask = 0;
            let bestScore = Infinity;

            for (let i = 0; i < 8; i++) {
                applyMask(matrix, reserved, i);
                addFormatInfo(matrix, ecc, i);

                const score = evaluateMatrix(matrix);

                if (score < bestScore) {
                    bestScore = score;
                    bestMask = i;
                }

                // Restore original data.
                applyMask(matrix, reserved, i);
            }

            mask = bestMask;
        }

        applyMask(matrix, reserved, mask);
        addFormatInfo(matrix, ecc, mask);

        return matrix;
    }

    // Public QRCode API.
    const QRCode = {

        // Generate QR matrix.
        generate(data, options = {}) {
            const eccName = String(
                options.ecclevel ?? "L"
            ).toUpperCase();

            if (!(eccName in ECC)) {
                throw new Error("Invalid ECC level. Use L, M, Q or H.");
            }

            let ecc = ECC[eccName];

            const getSegmentsForVersion = (ver) => {
                if (options.mode != null) {
                    const forcedMode = MODES[String(options.mode).toLowerCase()];

                    if (!forcedMode) {
                        throw new Error(
                            "Invalid mode. Use numeric, alphanumeric or octet."
                        );
                    }

                    return [{ mode: forcedMode, data: validateData(forcedMode, data) }];
                }

                if (typeof data === "string") {
                    return buildOptimalSegments(data, ver);
                }

                if (Array.isArray(data) || data instanceof Uint8Array) {
                    return [{ mode: MODES.octet, data: Array.from(data) }];
                }

                throw new Error("Invalid data input. Expected string or byte array.");
            };

            let version = options.version ?? -1;

            if (version !== -1 &&
                (!Number.isInteger(version) ||
                 version < 1 || version > 40)) {
                throw new Error("QR version must be between 1 and 40.");
            }

            let segments;

            if (version === -1) {
                version = 1;

                while (version <= 40) {
                    if (version === 1 || version === 10 || version === 27) {
                        segments = getSegmentsForVersion(version);
                    }

                    if (totalSegmentsBits(version, segments) <= dataBits(version, ecc)) {
                        break;
                    }

                    version++;
                }

                if (version > 40) {
                    throw new Error("Data is too large for a QR code.");
                }
            } else {
                segments = getSegmentsForVersion(version);

                if (totalSegmentsBits(version, segments) > dataBits(version, ecc)) {
                    throw new Error(
                        "Data exceeds the capacity of the selected QR version."
                    );
                }
            }

            // Auto-Boost ECC: upgrade error correction if capacity allows without changing version.
            const boostEcc = options.boostecc !== false;

            if (boostEcc) {
                const usedBits = totalSegmentsBits(version, segments);

                for (const candidate of [ECC.H, ECC.Q, ECC.M]) {
                    if (usedBits <= dataBits(version, candidate)) {
                        ecc = candidate;
                        break;
                    }
                }
            }

            const mask = options.mask ?? -1;

            if (!Number.isInteger(mask) || mask < -1 || mask > 7) {
                throw new Error("Mask must be between 0 and 7, or -1.");
            }

            return buildQR(segments, version, ecc, mask);
        },

        // Generate SVG element.
        generateSVG(data, options = {}) {
            const matrix = this.generate(data, options);

            if (typeof document === "undefined") {
                throw new Error("SVG output requires a browser.");
            }

            const moduleSize = Math.max(
                Number(options.modulesize ?? 5), 0.5
            );

            const margin = Math.max(
                Number(options.margin ?? 4), 0
            );

            if (!Number.isFinite(moduleSize) ||
                !Number.isFinite(margin)) {
                throw new Error("Invalid size or margin.");
            }

            const foreground = options.foreground ?? "#000000";
            const background = options.background === undefined
                ? "#ffffff"
                : options.background;

            const size = matrix.length;
            const total = moduleSize * (size + margin * 2);
            const ns = "http://www.w3.org/2000/svg";

            const svg = document.createElementNS(ns, "svg");

            svg.setAttribute("xmlns", ns);
            svg.setAttribute("viewBox", `0 0 ${total} ${total}`);
            svg.setAttribute("width", total);
            svg.setAttribute("height", total);
            svg.setAttribute("shape-rendering", "crispEdges");
            svg.setAttribute("role", "img");

            if (background !== null && background !== "transparent") {
                const bg = document.createElementNS(ns, "rect");

                bg.setAttribute("width", total);
                bg.setAttribute("height", total);
                bg.setAttribute("fill", background);

                svg.appendChild(bg);
            }

            const path = document.createElementNS(ns, "path");
            let commands = "";

            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    if (matrix[y][x]) {
                        commands +=
                            `M${(x+margin)*moduleSize},` +
                            `${(y+margin)*moduleSize}h${moduleSize}` +
                            `v${moduleSize}h-${moduleSize}z`;
                    }
                }
            }

            path.setAttribute("d", commands);
            path.setAttribute("fill", foreground);

            svg.appendChild(path);

            return svg;
        },

        // Generate HTML element.
        generateHTML(data, options = {}) {
            const container = document.createElement("div");

            container.className = "qrcode";
            container.appendChild(this.generateSVG(data, options));

            return container;
        },

        // Generate PNG data URL.
        generatePNG(data, options = {}) {
            const matrix = this.generate(data, options);

            if (typeof document === "undefined") {
                throw new Error("PNG output requires a browser.");
            }

            const moduleSize = Math.max(
                Number(options.modulesize ?? 5), 0.5
            );

            const margin = Math.max(
                Number(options.margin ?? 4), 0
            );

            if (!Number.isFinite(moduleSize) || !Number.isFinite(margin)) {
                throw new Error("Invalid size or margin.");
            }
            
            const size = matrix.length;
            const total = moduleSize * (size + margin * 2);
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = Math.ceil(total);
            const ctx = canvas.getContext("2d");
            if (!ctx) {
                throw new Error("Canvas is not supported.");
            }

            const background = options.background === undefined
            ? "#ffffff"
            : options.background;
            const foreground = options.foreground ?? "#000000";

            if (background !== null && background !== "transparent") {
                ctx.fillStyle = background;
                ctx.fillRect(0, 0, canvas.width, canvas.height);
            }
            
            ctx.fillStyle = foreground;
            for (let y = 0; y < size; y++) {
                for (let x = 0; x < size; x++) {
                    if (matrix[y][x]) {
                        ctx.fillRect(
                            (x + margin) * moduleSize,
                            (y + margin) * moduleSize,
                            moduleSize,
                            moduleSize
                        );
                    }
                }
            }
            
            return canvas.toDataURL("image/png");
        }
    };
    return QRCode;
});

