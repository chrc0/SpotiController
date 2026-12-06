'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const COLORS = {
    GREEN: [0x1d, 0xb9, 0x54, 255],
    DARK: [0x08, 0x0a, 0x0b, 255],
    WHITE: [0xff, 0xff, 0xff, 255],
    MUTED: [0xa7, 0xb0, 0xaa, 255],
    DISABLED: [0x4b, 0x53, 0x4e, 255],
    TRANSPARENT: [0, 0, 0, 0]
};

const SUB_OFFSETS = [-0.375, -0.125, 0.125, 0.375];

function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        c ^= buf[i];
        for (let k = 0; k < 8; k += 1) {
            c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
        }
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
    const vx = x2 - x1;
    const vy = y2 - y1;
    const wx = px - x1;
    const wy = py - y1;
    const lenSq = vx * vx + vy * vy;
    if (lenSq <= 0) {
        return Math.hypot(px - x1, py - y1);
    }
    let t = (wx * vx + wy * vy) / lenSq;
    if (t < 0) {
        t = 0;
    } else if (t > 1) {
        t = 1;
    }
    const projX = x1 + t * vx;
    const projY = y1 + t * vy;
    return Math.hypot(px - projX, py - projY);
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
    const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
    const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
    const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
    const hasNeg = (d1 < 0) || (d2 < 0) || (d3 < 0);
    const hasPos = (d1 > 0) || (d2 > 0) || (d3 > 0);
    return !(hasNeg && hasPos);
}

function pointInRoundedRect(px, py, x1, y1, x2, y2, radius) {
    if (px < x1 || px > x2 || py < y1 || py > y2) {
        return false;
    }
    const r = Math.max(0, Math.min(radius, (x2 - x1) / 2, (y2 - y1) / 2));
    const clampedX = Math.max(x1 + r, Math.min(x2 - r, px));
    const clampedY = Math.max(y1 + r, Math.min(y2 - r, py));
    return Math.hypot(px - clampedX, py - clampedY) <= r;
}

function pointOnArc(px, py, cx, cy, radius, halfStroke, startDeg, endDeg) {
    const dx = px - cx;
    const dy = py - cy;
    const dist = Math.hypot(dx, dy);
    if (Math.abs(dist - radius) > halfStroke) {
        const sRad = (startDeg * Math.PI) / 180;
        const eRad = (endDeg * Math.PI) / 180;
        const cap1 = Math.hypot(px - (cx + radius * Math.cos(sRad)), py - (cy + radius * Math.sin(sRad))) <= halfStroke;
        const cap2 = Math.hypot(px - (cx + radius * Math.cos(eRad)), py - (cy + radius * Math.sin(eRad))) <= halfStroke;
        return cap1 || cap2;
    }
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (deg >= startDeg && deg <= endDeg) {
        return true;
    }
    const sRad = (startDeg * Math.PI) / 180;
    const eRad = (endDeg * Math.PI) / 180;
    const cap1 = Math.hypot(px - (cx + radius * Math.cos(sRad)), py - (cy + radius * Math.sin(sRad))) <= halfStroke;
    const cap2 = Math.hypot(px - (cx + radius * Math.cos(eRad)), py - (cy + radius * Math.sin(eRad))) <= halfStroke;
    return cap1 || cap2;
}

function renderSupersampledPng(width, height, sampleFn) {
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // 8-bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const stride = 1 + width * 4;
    const raw = Buffer.alloc(stride * height);
    const totalSamples = SUB_OFFSETS.length * SUB_OFFSETS.length;

    for (let y = 0; y < height; y += 1) {
        const row = y * stride;
        raw[row] = 0; // filter None
        for (let x = 0; x < width; x += 1) {
            let sumPremulR = 0;
            let sumPremulG = 0;
            let sumPremulB = 0;
            let sumA = 0;

            for (let sy = 0; sy < SUB_OFFSETS.length; sy += 1) {
                const py = y + 0.5 + SUB_OFFSETS[sy];
                for (let sx = 0; sx < SUB_OFFSETS.length; sx += 1) {
                    const px = x + 0.5 + SUB_OFFSETS[sx];
                    const rgba = sampleFn(px, py);
                    const a = rgba[3];
                    if (a > 0) {
                        sumPremulR += rgba[0] * a;
                        sumPremulG += rgba[1] * a;
                        sumPremulB += rgba[2] * a;
                        sumA += a;
                    }
                }
            }

            const off = row + 1 + x * 4;
            if (sumA <= 0) {
                raw[off] = 0;
                raw[off + 1] = 0;
                raw[off + 2] = 0;
                raw[off + 3] = 0;
            } else {
                const outA = Math.round(sumA / totalSamples);
                raw[off] = Math.min(255, Math.round(sumPremulR / sumA));
                raw[off + 1] = Math.min(255, Math.round(sumPremulG / sumA));
                raw[off + 2] = Math.min(255, Math.round(sumPremulB / sumA));
                raw[off + 3] = Math.min(255, outA);
            }
        }
    }

    const idat = zlib.deflateSync(raw);
    return Buffer.concat([
        signature,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', idat),
        pngChunk('IEND', Buffer.alloc(0))
    ]);
}

function makeSkipPrevIcon(color) {
    return renderSupersampledPng(28, 28, function (x, y) {
        if (pointInRoundedRect(x, y, 4, 5, 7.5, 23, 1.5)) {
            return color;
        }
        if (pointInTriangle(x, y, 9.5, 14, 23, 5.5, 23, 22.5)) {
            return color;
        }
        return COLORS.TRANSPARENT;
    });
}

function makeSkipNextIcon(color) {
    return renderSupersampledPng(28, 28, function (x, y) {
        if (pointInTriangle(x, y, 18.5, 14, 5, 5.5, 5, 22.5)) {
            return color;
        }
        if (pointInRoundedRect(x, y, 20.5, 5, 24, 23, 1.5)) {
            return color;
        }
        return COLORS.TRANSPARENT;
    });
}

const ICON_BUILDERS = [
    {
        name: 'ic_play_circle.png',
        build: function () {
            return renderSupersampledPng(88, 88, function (x, y) {
                const dist = Math.hypot(x - 44, y - 44);
                if (dist > 43) {
                    return COLORS.TRANSPARENT;
                }
                if (pointInTriangle(x, y, 35.5, 28, 35.5, 60, 61.5, 44)) {
                    return COLORS.DARK;
                }
                return COLORS.GREEN;
            });
        }
    },
    {
        name: 'ic_pause_bars.png',
        build: function () {
            return renderSupersampledPng(24, 28, function (x, y) {
                if (
                    pointInRoundedRect(x, y, 1, 1, 8.5, 27, 2.5) ||
                    pointInRoundedRect(x, y, 15.5, 1, 23, 27, 2.5)
                ) {
                    return COLORS.WHITE;
                }
                return COLORS.TRANSPARENT;
            });
        }
    },
    {
        name: 'ic_prev.png',
        build: function () {
            return makeSkipPrevIcon(COLORS.WHITE);
        }
    },
    {
        name: 'ic_prev_disabled.png',
        build: function () {
            return makeSkipPrevIcon(COLORS.DISABLED);
        }
    },
    {
        name: 'ic_next.png',
        build: function () {
            return makeSkipNextIcon(COLORS.WHITE);
        }
    },
    {
        name: 'ic_next_disabled.png',
        build: function () {
            return makeSkipNextIcon(COLORS.DISABLED);
        }
    },
    {
        name: 'ic_saved_on.png',
        build: function () {
            return renderSupersampledPng(32, 32, function (x, y) {
                if (Math.hypot(x - 16, y - 16) > 14.5) {
                    return COLORS.TRANSPARENT;
                }
                if (
                    distToSegment(x, y, 9.5, 16.5, 14, 21) <= 1.65 ||
                    distToSegment(x, y, 14, 21, 22.5, 11.5) <= 1.65
                ) {
                    return COLORS.DARK;
                }
                return COLORS.GREEN;
            });
        }
    },
    {
        name: 'ic_saved_off.png',
        build: function () {
            return renderSupersampledPng(32, 32, function (x, y) {
                const dist = Math.hypot(x - 16, y - 16);
                if (dist >= 12.3 && dist <= 14.5) {
                    return COLORS.MUTED;
                }
                if (
                    distToSegment(x, y, 10.5, 16, 21.5, 16) <= 1.15 ||
                    distToSegment(x, y, 16, 10.5, 16, 21.5) <= 1.15
                ) {
                    return COLORS.MUTED;
                }
                return COLORS.TRANSPARENT;
            });
        }
    },
    {
        name: 'ic_spotify.png',
        build: function () {
            return renderSupersampledPng(36, 36, function (x, y) {
                if (Math.hypot(x - 18, y - 18) > 16.5) {
                    return COLORS.TRANSPARENT;
                }
                if (
                    pointOnArc(x, y, 16, 34, 22.5, 1.35, -112, -55) ||
                    pointOnArc(x, y, 16, 33, 17.2, 1.15, -110, -57) ||
                    pointOnArc(x, y, 16, 32, 12.2, 1.0, -108, -59)
                ) {
                    return COLORS.DARK;
                }
                return COLORS.GREEN;
            });
        }
    },
    {
        name: 'ic_device_vol.png',
        build: function () {
            return renderSupersampledPng(28, 28, function (x, y) {
                if (
                    pointInRoundedRect(x, y, 3, 9.5, 8, 18.5, 1.4) ||
                    pointInTriangle(x, y, 6.5, 14, 13.5, 5.5, 13.5, 22.5) ||
                    pointOnArc(x, y, 13.5, 14, 5.2, 1.05, -42, 42) ||
                    pointOnArc(x, y, 13.5, 14, 9.2, 1.05, -44, 44)
                ) {
                    return COLORS.WHITE;
                }
                return COLORS.TRANSPARENT;
            });
        }
    },
    {
        name: 'ic_back.png',
        build: function () {
            return renderSupersampledPng(24, 24, function (x, y) {
                if (
                    distToSegment(x, y, 15.5, 5, 8.5, 12) <= 1.5 ||
                    distToSegment(x, y, 8.5, 12, 15.5, 19) <= 1.5
                ) {
                    return COLORS.GREEN;
                }
                return COLORS.TRANSPARENT;
            });
        }
    }
];

function isMatchingPngDimensions(filePath, expectedWidth, expectedHeight) {
    if (!fs.existsSync(filePath)) {
        return false;
    }
    const existing = fs.readFileSync(filePath);
    if (existing.length < 33) {
        return false;
    }
    return existing.readUInt32BE(16) === expectedWidth && existing.readUInt32BE(20) === expectedHeight;
}

function ensureFigmaUiIcons(iconsDir, options) {
    const opts = options || {};
    const force = Boolean(opts.force);
    fs.mkdirSync(iconsDir, { recursive: true });
    const results = [];

    for (let i = 0; i < ICON_BUILDERS.length; i += 1) {
        const entry = ICON_BUILDERS[i];
        const targetPath = path.join(iconsDir, entry.name);
        const pngBuffer = entry.build();
        const width = pngBuffer.readUInt32BE(16);
        const height = pngBuffer.readUInt32BE(20);
        if (force || !isMatchingPngDimensions(targetPath, width, height)) {
            fs.writeFileSync(targetPath, pngBuffer);
            results.push(`${entry.name}:${width}x${height}(generated)`);
        } else {
            fs.writeFileSync(targetPath, pngBuffer);
            results.push(`${entry.name}:${width}x${height}`);
        }
    }

    return results;
}

module.exports = {
    ensureFigmaUiIcons: ensureFigmaUiIcons
};
