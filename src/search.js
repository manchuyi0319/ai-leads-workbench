'use strict';
// src/search.js —— 公开网页搜索（360 搜索 HTML，无需 API Key）
// 只读公开搜索结果页；用于发现「招聘 / 招标 / 企业动态」这类公开信号。
const { decodeEntities, htmlToText, sleep, hostOf } = require('./util');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const HOST_SOURCE = [
  [/liepin\.com$/i, '猎聘'],
  [/zhaopin\.com$/i, '智联招聘'],
  [/zhipin\.com$/i, 'BOSS直聘'],
  [/51job\.com$/i, '前程无忧'],
  [/lagou\.com$/i, '拉勾'],
  [/ccgp\.gov\.cn$/i, '中国政府采购网'],
  [/chinabidding\.(cn|com\.cn)$/i, '中国采购与招标网'],
  [/qianlima\.com$/i, '千里马招标网'],
  [/bidcenter\.com\.cn$/i, '招标采购导航网'],
  [/chinabidding\.mofcom\.gov\.cn$/i, '中国国际招标网'],
  [/sohu\.com$/i, '搜狐'],
  [/163\.com$/i, '网易'],
  [/qq\.com$/i, '腾讯网'],
  [/sina\.com(\.cn)?$/i, '新浪'],
  [/gov\.cn$/i, '政府网站'],
  [/baidu\.com$/i, '百家号'],
  [/zhihu\.com$/i, '知乎'],
  [/weixin\.qq\.com$/i, '公众号'],
];

function sourceName(url, title = '') {
  const host = hostOf(url);
  for (const [rx, name] of HOST_SOURCE) if (rx.test(host)) return name;
  const t = String(title);
  const i = t.lastIndexOf(' - ');
  if (i > 0 && t.length - i <= 12) return t.slice(i + 3).trim();
  return host || '网页';
}

/** 解析 360 搜索结果页 HTML */
function parse360(html) {
  const out = [];
  const s = String(html || '');
  const blocks = s.split(/<li[^>]+class="res-list[^"]*"/i).slice(1);
  for (const b of blocks) {
    const m = b.match(/<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!m) continue;
    let href = decodeEntities(m[1]).trim();
    if (href.startsWith('/')) href = 'https://www.so.com' + href;
    if (!/^https?:\/\//i.test(href)) continue;
    // 只保留 www.so.com/link?... 跳转链接（后面会还原）；过滤站内聚合页 / 搜索页
    try {
      const u = new URL(href);
      if (/^(?:news\.)?so\.com$/i.test(u.hostname) && !/^\/link/.test(u.pathname)) continue;
    } catch (e) { continue; }
    const title = htmlToText(String(m[2]).replace(/<\/?(?:em|b|strong|span|font|i|u|mark|wbr)[^>]*>/gi, ''));
    if (!title) continue;
    let rest = b;
    const posIdx = b.indexOf('data-result-pos');
    if (posIdx >= 0) {
      const gt = b.indexOf('>', posIdx);
      if (gt >= 0) rest = b.slice(gt + 1);
    }
    let snippet = htmlToText(rest.replace(/<\/?(?:em|b|strong|span|font|i|u|mark|wbr)[^>]*>/gi, '')).replace(/^["'>\s]+/, '');
    out.push({ title, href, snippet: snippet.slice(0, 300) });
  }
  // 同页去重（按标题）
  const seen = new Set();
  return out.filter((it) => {
    const k = it.title + '|' + it.href;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function fetchWithRetry(url, opts = {}, tries = 2) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      return await fetch(url, { ...opts, signal: AbortSignal.timeout(opts.timeoutMs || 20000) });
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await sleep(1200);
    }
  }
  throw lastErr || new Error('请求失败');
}

/** 360 搜索一页 */
async function searchWeb(query, { page = 1 } = {}) {
  const url = `https://www.so.com/s?q=${encodeURIComponent(query)}&pn=${page}`;
  const res = await fetchWithRetry(url, {
    headers: {
      'User-Agent': UA,
      'Accept': 'text/html,application/xhtml+xml',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      'Referer': 'https://www.so.com/',
    },
  });
  if (!res.ok) throw new Error(`搜索返回 HTTP ${res.status}`);
  const html = await res.text();
  if (/安全验证|验证码/.test(html.slice(0, 3000))) throw new Error('搜索触发安全验证，稍后再试');
  return parse360(html);
}

/** 360 跳转链接 → 真实地址；直链原样返回 */
async function resolveUrl(href, { timeoutMs = 12000 } = {}) {
  const raw = String(href || '').trim();
  if (!/^https?:\/\//i.test(raw)) return '';
  let u;
  try { u = new URL(raw); } catch (e) { return ''; }
  if (!/(^|\.)so\.com$/i.test(u.hostname) || !/^\/link/.test(u.pathname)) return raw;
  try {
    const res = await fetchWithRetry(raw, {
      headers: { 'User-Agent': UA, 'Referer': 'https://www.so.com/' },
      redirect: 'manual',
      timeoutMs,
    }, 2);
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (loc && /^https?:\/\//i.test(loc) && !/so\.com\/link/.test(loc)) return loc;
    }
    const html = await res.text();
    const m = html.match(/location\.replace\(\s*["']([^"']+)["']\s*\)/i)
      || html.match(/URL='([^']+)'/i)
      || html.match(/href="(https?:\/\/[^"]+)"/i);
    if (m && /^https?:\/\//i.test(m[1])) return decodeEntities(m[1]);
  } catch (e) {
    // 还原失败：保留原链接，至少能人工点开
  }
  return raw;
}

module.exports = { parse360, searchWeb, resolveUrl, sourceName, UA, fetchWithRetry };
