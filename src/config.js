'use strict';
// src/config.js —— 本地配置（存在用户数据目录，不进仓库）
const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULTS = {
  schema: 1,
  llm: {
    base_url: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    api_key: '',
  },
  profile: {
    company: '',
    service: 'AI 智能体定制开发 / AIGC 企业内训',
    price_hint: '',
    wechat: '',
    phone: '',
    city: '长沙',
  },
  search: {
    pages: 1,
    max_results: 24,
    max_fetch: 8,
  },
};

function dataDir() {
  const dir = process.env.ALW_HOME || path.join(process.env.APPDATA || os.homedir(), 'ai-leads-workbench');
  return dir;
}

function configPath() {
  return path.join(dataDir(), 'config.json');
}

function isObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function mergeDeep(base, patch) {
  const out = { ...base };
  if (!isObj(patch)) return out;
  for (const [k, v] of Object.entries(patch)) {
    if (isObj(v) && isObj(base[k])) out[k] = mergeDeep(base[k], v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

function cleanStr(v, max = 200) {
  return String(v === undefined || v === null ? '' : v).trim().slice(0, max);
}

function getConfig() {
  let raw = {};
  try {
    if (fs.existsSync(configPath())) raw = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch (e) {
    raw = {};
  }
  return mergeDeep(DEFAULTS, raw);
}

/** 保存配置：只接受已知字段；api_key 为空字符串时表示「不修改」 */
function saveConfig(patch) {
  const cur = getConfig();
  const p = isObj(patch) ? patch : {};
  const next = JSON.parse(JSON.stringify(cur));

  if (isObj(p.llm)) {
    if (typeof p.llm.base_url === 'string') next.llm.base_url = cleanStr(p.llm.base_url, 300).replace(/\/+$/, '');
    if (typeof p.llm.model === 'string') next.llm.model = cleanStr(p.llm.model, 100) || DEFAULTS.llm.model;
    if (typeof p.llm.api_key === 'string' && p.llm.api_key.trim()) next.llm.api_key = p.llm.api_key.trim().slice(0, 300);
    if (p.llm.clear_api_key === true) next.llm.api_key = '';
  }
  if (isObj(p.profile)) {
    for (const k of Object.keys(DEFAULTS.profile)) {
      if (typeof p.profile[k] === 'string') {
        next.profile[k] = cleanStr(p.profile[k], k === 'service' || k === 'price_hint' ? 500 : 120);
      }
    }
  }
  if (isObj(p.search)) {
    for (const k of ['pages', 'max_results', 'max_fetch']) {
      if (p.search[k] !== undefined && Number.isFinite(Number(p.search[k]))) {
        next.search[k] = Math.max(1, Math.min(60, Math.round(Number(p.search[k]))));
      }
    }
  }
  if (!/^https?:\/\//i.test(next.llm.base_url)) next.llm.base_url = DEFAULTS.llm.base_url;

  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function maskKey(k) {
  const s = String(k || '');
  if (!s) return '';
  if (s.length <= 8) return '*'.repeat(s.length);
  return s.slice(0, 4) + '*'.repeat(s.length - 8) + s.slice(-4);
}

/** 给前端的配置：不回传明文 Key */
function publicConfig(cfg = getConfig()) {
  const out = JSON.parse(JSON.stringify(cfg));
  const key = out.llm.api_key || '';
  out.llm.api_key = '';
  out.llm.api_key_set = !!key;
  out.llm.api_key_masked = maskKey(key);
  return out;
}

module.exports = { dataDir, configPath, getConfig, saveConfig, publicConfig, DEFAULTS };
