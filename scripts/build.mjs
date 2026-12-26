#!/usr/bin/env node
// scripts/build.mjs —— 打包 Windows x64 桌面端到 dist/AI获客工作台-win32-x64/
import { packager } from '@electron/packager';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = process.env.ALW_OUT_DIR ? path.resolve(process.env.ALW_OUT_DIR) : 'dist';

process.env.ELECTRON_MIRROR = process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/';

const out = await packager({
  dir: ROOT,
  name: 'AI获客工作台',
  platform: 'win32',
  arch: 'x64',
  out: OUT_DIR,
  overwrite: true,
  prune: true,
  asar: true,
  ignore: [/^[\\/](dist|\.git|scripts|node_modules|tests|data|exports)([\\/]|$)/, /^[\\/]\.workbuddy([\\/]|$)/],
  quiet: false,
});

console.log('\n[build] 输出：' + out.join(', '));
