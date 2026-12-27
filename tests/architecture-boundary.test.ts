import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const HEADLESS_DIRS = ['src/core', 'src/config', 'src/types'];
const CLIENT_DIR = 'src/client';
const PLAYBACK_DIR = 'src/client/playback';
const SOURCE_FILE_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

interface BoundaryRule {
  readonly label: string;
  readonly matches: (specifier: string) => boolean;
}

const HEADLESS_FORBIDDEN_IMPORTS: readonly BoundaryRule[] = [
  { label: 'client/', matches: (s) => s.includes('client/') },
  { label: 'sim/', matches: (s) => s.includes('sim/') },
  { label: 'cli/', matches: (s) => s.includes('cli/') },
  { label: 'react', matches: (s) => /^react(?:-dom)?(?:\/|$)/.test(s) },
  { label: 'pixi.js', matches: (s) => s === 'pixi.js' || s.startsWith('pixi.js/') },
  { label: 'howler', matches: (s) => s === 'howler' || s.startsWith('howler/') },
  { label: 'node:', matches: (s) => s.startsWith('node:') },
];

const CLIENT_FORBIDDEN_IMPORTS: readonly BoundaryRule[] = [
  { label: 'sim/', matches: (s) => s.includes('sim/') },
  { label: 'cli/', matches: (s) => s.includes('cli/') },
  { label: 'node:', matches: (s) => s.startsWith('node:') },
];

/** 播放驱动层必须保持纯 TS：严禁依赖 UI/渲染库，便于单测直接驱动。 */
const PLAYBACK_FORBIDDEN_IMPORTS: readonly BoundaryRule[] = [
  { label: 'react', matches: (s) => /^react(?:-dom)?(?:\/|$)/.test(s) },
  { label: 'pixi.js', matches: (s) => s === 'pixi.js' || s.startsWith('pixi.js/') },
  { label: 'howler', matches: (s) => s === 'howler' || s.startsWith('howler/') },
];

/** 纯逻辑模块（骨架运动学 / 资产清单 / 特效数据）：零 PixiJS / React / 音频依赖。 */
const PURE_CLIENT_MODULE_FILES: readonly string[] = [
  'src/client/stage/rig/rigKinematics.ts',
  'src/client/stage/rig/facingFlip.ts',
  'src/client/stage/rig/rigMount.ts',
  'src/client/stage/assets/archetypeTheme.ts',
  'src/client/stage/assets/arenaLayout.ts',
  'src/client/stage/assets/assetManifest.ts',
  'src/client/stage/assets/assetFallback.ts',
  'src/client/stage/assets/placeholderSpec.ts',
  'src/client/stage/vfx/slashArc.ts',
  'src/client/stage/vfx/crossStar.ts',
  'src/client/stage/vfx/afterimage.ts',
  'src/client/stage/vfx/landingDust.ts',
  'src/client/stage/vfx/projectileView.ts',
];

function collectSourceFiles(dir: string): string[] {
  const absolute = join(ROOT, dir);
  const files: string[] = [];

  for (const entry of readdirSync(absolute)) {
    const entryPath = join(absolute, entry);
    if (statSync(entryPath).isDirectory()) {
      files.push(...collectSourceFiles(join(dir, entry)));
    } else if (SOURCE_FILE_RE.test(entry)) {
      files.push(entryPath);
    }
  }

  return files;
}

function extractImportSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  const patterns = [
    /\b(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
  ];

  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      specifiers.push(match[1]);
    }
  }

  return specifiers;
}

function scanFiles(
  files: readonly string[],
  rules: readonly BoundaryRule[],
): string[] {
  const violations: string[] = [];

  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const relPath = relative(ROOT, file).split(sep).join('/');

    for (const specifier of extractImportSpecifiers(source)) {
      for (const rule of rules) {
        if (rule.matches(specifier)) {
          violations.push(`${relPath} imports "${specifier}" (forbidden: ${rule.label})`);
        }
      }
    }
  }

  return violations;
}

function scanImports(
  dirs: readonly string[],
  rules: readonly BoundaryRule[],
): string[] {
  const files: string[] = [];
  for (const dir of dirs) {
    files.push(...collectSourceFiles(dir));
  }
  return scanFiles(files, rules);
}

describe('architecture boundary', () => {
  it('keeps headless modules free of client, sim, cli, node and browser dependencies', () => {
    const headlessViolations = scanImports(HEADLESS_DIRS, HEADLESS_FORBIDDEN_IMPORTS);
    const clientViolations = scanImports([CLIENT_DIR], CLIENT_FORBIDDEN_IMPORTS);

    expect([...headlessViolations, ...clientViolations]).toEqual([]);
  });

  it('keeps playback driver free of React, PixiJS and audio libraries', () => {
    const playbackViolations = scanImports(
      [PLAYBACK_DIR],
      PLAYBACK_FORBIDDEN_IMPORTS,
    );

    expect(playbackViolations).toEqual([]);
  });

  it('keeps rig kinematics, asset specs and vfx systems free of PixiJS, React and audio', () => {
    const files = PURE_CLIENT_MODULE_FILES.map((path) => join(ROOT, path));
    expect(scanFiles(files, PLAYBACK_FORBIDDEN_IMPORTS)).toEqual([]);
  });
});
