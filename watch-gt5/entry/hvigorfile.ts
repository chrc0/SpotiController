import * as fs from 'fs';
import * as zlib from 'zlib';
import { FileUtil, HvigorNode, HvigorPlugin } from '@ohos/hvigor';
import { legacyHapTasks } from '@ohos/hvigor-ohos-plugin';

declare function require(id: string): { ensureFigmaUiIcons: (iconsDir: string) => string[] };
const { ensureFigmaUiIcons } = require('./figmaIcons.js');

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSpotifyIconPng(size: number): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + size * 4;
  const raw = Buffer.alloc(stride * size);
  const half = (size - 1) / 2;
  const outerR = size * 0.48;
  const innerR = size * 0.22;

  for (let y = 0; y < size; y += 1) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < size; x += 1) {
      const dx = x - half;
      const dy = y - half;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const off = row + 1 + x * 4;
      if (dist <= outerR) {
        if (dist <= innerR) {
          // Dark center dot
          raw[off] = 18;
          raw[off + 1] = 18;
          raw[off + 2] = 18;
          raw[off + 3] = 255;
        } else {
          // Spotify green (#1DB954)
          raw[off] = 29;
          raw[off + 1] = 185;
          raw[off + 2] = 84;
          raw[off + 3] = 255;
        }
      } else {
        raw[off] = 0;
        raw[off + 1] = 0;
        raw[off + 2] = 0;
        raw[off + 3] = 0;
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

function ensurePngSize(filePath: string, size: number): string {
  if (FileUtil.exist(filePath)) {
    const existing = FileUtil.readFileSync(filePath);
    if (
      existing.length >= 24 &&
      existing.readUInt32BE(16) === size &&
      existing.readUInt32BE(20) === size
    ) {
      return `${size}x${size}`;
    }
  }
  fs.writeFileSync(filePath, createSpotifyIconPng(size));
  return `${size}x${size}(generated)`;
}

function patchLiteWearableConfigPlugin(): HvigorPlugin {
  return {
    pluginId: 'spoticontroller-lite-config-patch',
    apply(node: HvigorNode) {
      const moduleDir = node.getNodePath();
      const mediaDir = FileUtil.pathResolve(moduleDir, 'src', 'main', 'resources', 'base', 'media');
      const uiIconsDir = FileUtil.pathResolve(moduleDir, 'src', 'main', 'js', 'MainAbility', 'common', 'icons');
      const iconStatus = ensurePngSize(FileUtil.pathResolve(mediaDir, 'icon.png'), 114);
      const smallIconStatus = ensurePngSize(FileUtil.pathResolve(mediaDir, 'icon_small.png'), 80);
      const uiIconsSummary = ensureFigmaUiIcons(uiIconsDir);

      node.registerTask({
        name: 'default@PatchLiteConfig',
        dependencies: ['default@LegacyHookCompileResource', 'default@LegacyCompileLiteJS'],
        postDependencies: ['default@LegacyGenerateLiteCode'],
        run() {
          const resConfigPath = FileUtil.pathResolve(
            moduleDir,
            'build',
            'default',
            'intermediates',
            'res',
            'default',
            'config.json'
          );
          const loaderManifestPath = FileUtil.pathResolve(
            moduleDir,
            'build',
            'default',
            'intermediates',
            'loader_out_lite',
            'default',
            'js',
            'MainAbility',
            'manifest.json'
          );

          if (FileUtil.exist(resConfigPath)) {
            const cfg = FileUtil.readJson5(resConfigPath);
            if (cfg.app) {
              delete cfg.app.appEnvironments;
              cfg.app.apiVersion = {
                compatible: 7,
                target: 7,
                releaseType: 'Release'
              };
            }
            if (cfg.module && Array.isArray(cfg.module.abilities)) {
              for (const ability of cfg.module.abilities) {
                delete ability.skills;
                delete ability.visible;
              }
            }
            FileUtil.writeFileSync(resConfigPath, JSON.stringify(cfg, null, 2));
          } else {
            console.warn(`[PatchLiteConfig] config.json not found at ${resConfigPath}`);
          }

          if (FileUtil.exist(loaderManifestPath)) {
            const manifest = FileUtil.readJson5(loaderManifestPath);
            manifest.minPlatformVersion = 7;
            FileUtil.writeFileSync(loaderManifestPath, JSON.stringify(manifest));
          } else {
            console.warn(`[PatchLiteConfig] manifest.json not found at ${loaderManifestPath}`);
          }

          console.info(
            `[PatchLiteConfig] Sanitized config.json (apiVersion 7->7) & manifest.json (minPlatformVersion=7), icon=${iconStatus}, icon_small=${smallIconStatus}, uiIcons=${uiIconsSummary.length}`
          );
        }
      });
    }
  };
}

export default {
  system: legacyHapTasks,
  plugins: [patchLiteWearableConfigPlugin()]
};
