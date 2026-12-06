import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import figmaIcons from '../entry/figmaIcons.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const iconsDir = path.resolve(__dirname, '../entry/src/main/js/MainAbility/common/icons');
const mediaDir = path.resolve(__dirname, '../entry/src/main/resources/base/media');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const EXPECTED_UI_ICONS = [
    { name: 'ic_play_circle.png', width: 88, height: 88, expectRgb: [0x1d, 0xb9, 0x54] },
    { name: 'ic_pause_bars.png', width: 24, height: 28, expectRgb: [0xff, 0xff, 0xff] },
    { name: 'ic_prev.png', width: 28, height: 28, expectRgb: [0xff, 0xff, 0xff] },
    { name: 'ic_prev_disabled.png', width: 28, height: 28, expectRgb: [0x4b, 0x53, 0x4e] },
    { name: 'ic_next.png', width: 28, height: 28, expectRgb: [0xff, 0xff, 0xff] },
    { name: 'ic_next_disabled.png', width: 28, height: 28, expectRgb: [0x4b, 0x53, 0x4e] },
    { name: 'ic_saved_on.png', width: 32, height: 32, expectRgb: [0x1d, 0xb9, 0x54] },
    { name: 'ic_saved_off.png', width: 32, height: 32, expectRgb: [0xa7, 0xb0, 0xaa] },
    { name: 'ic_spotify.png', width: 36, height: 36, expectRgb: [0x1d, 0xb9, 0x54] },
    { name: 'ic_device_vol.png', width: 28, height: 28, expectRgb: [0xff, 0xff, 0xff] },
    { name: 'ic_back.png', width: 24, height: 24, expectRgb: [0x1d, 0xb9, 0x54] }
];

function inspectPng(filePath) {
    assert.equal(fs.existsSync(filePath), true, `Expected PNG at ${filePath}`);
    const buf = fs.readFileSync(filePath);
    assert.ok(buf.length > 33, `PNG too small: ${filePath}`);
    assert.deepEqual(buf.subarray(0, 8), PNG_SIGNATURE, `Invalid PNG signature: ${filePath}`);
    assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR');
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    const bitDepth = buf[24];
    const colorType = buf[25];

    const idatChunks = [];
    let offset = 8;
    while (offset + 8 <= buf.length) {
        const len = buf.readUInt32BE(offset);
        const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
        const data = buf.subarray(offset + 8, offset + 8 + len);
        if (type === 'IDAT') {
            idatChunks.push(data);
        }
        offset += 12 + len;
    }
    const raw = zlib.inflateSync(Buffer.concat(idatChunks));
    return { width, height, bitDepth, colorType, raw };
}

test('ensureFigmaUiIcons generates all 11 RGBA Figma icons with exact dimensions and non-empty artwork', () => {
    assert.equal(typeof figmaIcons.ensureFigmaUiIcons, 'function');
    const summary = figmaIcons.ensureFigmaUiIcons(iconsDir);
    assert.equal(Array.isArray(summary), true);
    assert.equal(summary.length, 11);

    for (const spec of EXPECTED_UI_ICONS) {
        const fullPath = path.join(iconsDir, spec.name);
        const info = inspectPng(fullPath);
        assert.equal(info.width, spec.width, `${spec.name} width mismatch`);
        assert.equal(info.height, spec.height, `${spec.name} height mismatch`);
        assert.equal(info.bitDepth, 8, `${spec.name} bitDepth must be 8`);
        assert.equal(info.colorType, 6, `${spec.name} colorType must be RGBA (6)`);

        const stride = 1 + info.width * 4;
        assert.equal(info.raw.length, stride * info.height);
        let visiblePixels = 0;
        let matchingColorPixels = 0;
        for (let y = 0; y < info.height; y += 1) {
            const row = y * stride;
            for (let x = 0; x < info.width; x += 1) {
                const off = row + 1 + x * 4;
                const r = info.raw[off];
                const g = info.raw[off + 1];
                const b = info.raw[off + 2];
                const a = info.raw[off + 3];
                if (a > 0) {
                    visiblePixels += 1;
                }
                if (a === 255 && r === spec.expectRgb[0] && g === spec.expectRgb[1] && b === spec.expectRgb[2]) {
                    matchingColorPixels += 1;
                }
            }
        }
        assert.ok(visiblePixels > 16, `${spec.name} must contain rendered opaque/anti-aliased pixels`);
        assert.ok(matchingColorPixels > 4, `${spec.name} must contain its Figma palette color`);
    }
});

test('launcher media icons icon.png (114x114) and icon_small.png (80x80) remain valid RGBA PNGs', () => {
    const mainIcon = inspectPng(path.join(mediaDir, 'icon.png'));
    assert.equal(mainIcon.width, 114);
    assert.equal(mainIcon.height, 114);
    assert.equal(mainIcon.colorType, 6);

    const smallIcon = inspectPng(path.join(mediaDir, 'icon_small.png'));
    assert.equal(smallIcon.width, 80);
    assert.equal(smallIcon.height, 80);
    assert.equal(smallIcon.colorType, 6);
});
