'use strict';
// src/util.js —— 后端通用小工具（零依赖）
const crypto = require('crypto');

function uid(prefix = 'l') {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const NAMED = {
  nbsp: ' ', ensp: ' ', emsp: ' ', quot: '"', apos: "'", amp: '&', lt: '<', gt: '>',
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…',
  middot: '·', bull: '•', times: '×', copy: '©', reg: '®', trade: '™', yen: '¥',
};

/** 解码 HTML 实体（含数字实体） */
function decodeEntities(s) {
  return String(s || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => (NAMED[n.toLowerCase()] !== undefined ? NAMED[n.toLowerCase()] : m));
}

function safeChar(code) {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '';
  try { return String.fromCodePoint(code); } catch (e) { return ''; }
}

/** 去掉 HTML 标签、脚本、样式，压成纯文本 */
function htmlToText(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article|dd|dt)>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[\u00a0\u3000\s]+/g, ' ')
    .trim();
}

/** 公司名归一化：去空白、全角括号转半角、小写、去常见后缀尾巴（用于比较/去重，不用于展示） */
function normalizeCompany(name) {
  return String(name || '')
    .replace(/[\s\u00a0（）()·,，.。]/g, '')
    .replace(/有限责任公司|股份有限公司|有限公司|集团有限公司|集团|公司$/g, '')
    .toLowerCase();
}

/** 归一化整段文本用于「是否出现在原文中」的校验（去空白、标点、全角转半角、小写） */
function normalizeForMatch(s) {
  return String(s || '')
    .normalize('NFKC')
    .replace(/[\s\u00a0\u3000·,，.。;；:：!！?？"'“”‘’()（）\[\]【】<>《》\-—_/\\|]+/g, '')
    .toLowerCase();
}

/** 粗略判断 URL 主机名 */
function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return ''; }
}

module.exports = { uid, nowIso, clamp, sleep, decodeEntities, htmlToText, normalizeCompany, normalizeForMatch, hostOf };
