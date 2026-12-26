'use strict';
// src/llm.js —— OpenAI 兼容接口调用（默认 DeepSeek）+ 企业线索抽取 + 事实校验
const { clamp, normalizeForMatch, normalizeCompany } = require('./util');

const JOB_SITE_RX = /^(猎聘|智联招聘|智联|BOSS直聘|boss直聘|前程无忧|51job|58同城|赶集网|拉勾|拉勾网|职友集|看准网|百度|百度百科|知乎|搜狐|网易|腾讯|腾讯网|新浪|360|教育宝|本地宝)/;

class LlmError extends Error {}

function apiUrl(base) {
  const b = String(base || 'https://api.deepseek.com').replace(/\/+$/, '');
  return /\/chat\/completions$/.test(b) ? b : `${b}/chat/completions`;
}

/**
 * 调用 chat/completions
 * @returns {Promise<string>} assistant 文本
 */
async function chat(cfg, messages, { temperature = 0.2, maxTokens = 700, timeoutMs = 60000, json = true } = {}) {
  const key = ((cfg && cfg.llm && cfg.llm.api_key) || '').trim();
  if (!key) throw new LlmError('还没有配置大模型 API Key，请到「设置」里填写（默认用 DeepSeek）');
  const model = (cfg.llm.model || 'deepseek-chat').trim();
  const baseBody = { model, messages, temperature, max_tokens: maxTokens, stream: false };
  const attempts = json ? [{ ...baseBody, response_format: { type: 'json_object' } }, baseBody] : [baseBody];
  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    try {
      const res = await fetch(apiUrl(cfg.llm.base_url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(attempts[i]),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const raw = await res.text();
      if (!res.ok) {
        let msg = raw.slice(0, 300);
        try {
          const j = JSON.parse(raw);
          msg = (j.error && (j.error.message || j.error.code)) || msg;
        } catch (_) {}
        // 某些兼容接口不支持 response_format：去掉后重试一次
        if (i === 0 && attempts.length > 1 && res.status === 400 && /response_format|json_object/i.test(raw)) {
          lastErr = new LlmError(`模型接口返回 ${res.status}：${msg}`);
          continue;
        }
        throw new LlmError(`模型接口返回 ${res.status}：${msg}`);
      }
      let data;
      try { data = JSON.parse(raw); } catch (e) { throw new LlmError('模型接口返回的不是 JSON'); }
      const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (typeof text !== 'string' || !text.trim()) throw new LlmError('模型返回内容为空');
      return text;
    } catch (e) {
      lastErr = e instanceof LlmError ? e : new LlmError(e && e.name === 'TimeoutError' ? '模型接口超时' : String((e && e.message) || e));
      if (e instanceof LlmError && !/返回 400/.test(e.message)) break;
    }
  }
  throw lastErr || new LlmError('模型调用失败');
}

async function testConnection(cfg) {
  const t0 = Date.now();
  const reply = await chat(cfg, [
    { role: 'system', content: '你是一个连通性测试助手。' },
    { role: 'user', content: '请只回复四个字：连接正常' },
  ], { temperature: 0, maxTokens: 20, json: false, timeoutMs: 30000 });
  return { ok: true, reply: reply.trim().slice(0, 40), ms: Date.now() - t0 };
}

const SYSTEM_PROMPT = [
  '你是一个严谨的企业线索分析助手，服务于一家做「AI 智能体定制开发 / AIGC 培训」的公司。',
  '你只能依据用户提供的材料做判断，绝对不允许编造材料里没有的信息（公司名、地区、电话、网址等）。',
].join('\n');

function buildExtractMessages(item) {
  const material = [
    `标题：${item.title || ''}`,
    `来源：${item.source || ''}`,
    `链接：${item.url || ''}`,
    `检索摘要：${item.snippet || ''}`,
    item.pageText ? `网页正文（截取）：${item.pageText.slice(0, 4500)}` : '网页正文：未抓取到',
  ].join('\n');
  const user = `以下是公开网页的检索结果。请判断它是否是一条值得跟进的 B 端企业线索（企业有 AI 智能体 / AIGC 相关需求信号：招聘相关岗位、招标采购、数字化转型立项等）。

${material}

只输出一个 JSON 对象，不要任何解释，字段如下：
{
 "is_lead": true 或 false,
 "company": "材料里出现的企业全称或简称；材料里没有就填空字符串；不要把招聘网站名、媒体名、培训机构名当成客户企业",
 "region": "企业所在城市（材料里出现才填，否则空字符串）",
 "industry": "行业（材料里出现或能从企业名判断才填，否则空字符串）",
 "signal_type": "招聘" 或 "招标" 或 "动态" 或 "其他",
 "summary": "用一句话复述材料里的事实（不超过 60 字），不要加推测",
 "demand": "你对这家企业需求的推断（不超过 50 字，开头写「推断：」）",
 "website": "官网域名（材料里出现才填，否则空字符串）",
 "contact": "联系电话或邮箱（材料里原样出现才填，否则空字符串）",
 "confidence": 0 到 1 之间的小数
}

判定 is_lead=false 的情况：培训机构/同行自己的招生广告、政策文件、行业综述、个人随笔、招聘平台首页或榜单页、与 AI 无关的内容、看不出具体企业的内容。`;
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: user },
  ];
}

function stripFence(text) {
  let t = String(text || '').trim();
  const m = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (m) t = m[1].trim();
  const first = t.indexOf('{');
  const last = t.lastIndexOf('}');
  if (first >= 0 && last > first) t = t.slice(first, last + 1);
  return t;
}

function parseJsonLoose(text) {
  const t = stripFence(text);
  try { return JSON.parse(t); } catch (e) {}
  // 容错：去掉尾逗号
  try { return JSON.parse(t.replace(/,\s*([}\]])/g, '$1')); } catch (e) {}
  throw new LlmError('模型输出不是合法 JSON');
}

const SIGNAL_TYPES = new Set(['招聘', '招标', '动态', '其他']);

function extractCompanyFromTitle(title) {
  const t = String(title || '');
  const rx = /([\u4e00-\u9fa5A-Za-z0-9（）()·]{2,26}?(?:股份有限公司|有限责任公司|有限公司|集团|研究院|设计院|事务所|工作室|中心|医院|学校|大学|学院))/g;
  let m;
  const out = [];
  while ((m = rx.exec(t))) {
    const name = m[1];
    if (JOB_SITE_RX.test(name)) continue;
    out.push(name);
  }
  // 去掉开头残留的岗位词（「招聘_」「AI智能体应用工程师招聘_」后的才是公司）
  const cleaned = out.map((x) => x.replace(/^.*?(?:招聘|诚聘|急聘|_|：|:)/, '')).filter((x) => x.length >= 4);
  return (cleaned[0] || out[0] || '').trim();
}

function digitsOnly(s) {
  return String(s || '').replace(/\D/g, '');
}

/**
 * 校验模型抽取结果，剔除编造字段。
 * @returns {{ok:boolean, reason?:string, data?:object}}
 */
function validateExtract(ext, item) {
  if (!ext || typeof ext !== 'object') return { ok: false, reason: '模型未返回对象' };
  if (ext.is_lead === false) return { ok: false, reason: '模型判定不是线索' };

  const corpusRaw = [item.title, item.snippet, item.pageText, item.url, item.source].filter(Boolean).join(' ');
  const corpus = normalizeForMatch(corpusRaw);
  const corpusDigits = digitsOnly(corpusRaw);

  let company = String(ext.company || '').trim().slice(0, 60);
  company = company.replace(/^.*?(?:招聘|诚聘|急聘)[_：:\s-]+/, '').trim();
  // 去掉模型从正文里连带抄出来的前缀（「项目采购单位是…」「采购人：…」）
  company = company.replace(/^.*?(?:采购单位是|采购单位|采购人|招标人|建设单位|项目业主|业主单位|发布单位|项目名称为|项目名称)[:：\s]*/, '').trim();
  company = company.replace(/^[「“"'（(【\[]+|[」”"'）)】\]]+$/g, '').trim();
  let verified = false;

  if (company && !JOB_SITE_RX.test(company)) {
    const n = normalizeForMatch(company);
    const nc = normalizeCompany(company);
    verified = (n.length >= 2 && corpus.includes(n)) || (nc.length >= 2 && normalizeForMatch(corpusRaw).includes(nc));
  }
  if (!verified) {
    const fromTitle = extractCompanyFromTitle(item.title);
    if (fromTitle) {
      company = fromTitle;
      verified = true;
    }
  }
  if (!company || JOB_SITE_RX.test(company)) {
    return { ok: false, reason: '未能确认企业名' };
  }
  if (verified && !corpus.includes(normalizeForMatch(company))) {
    // 标题规则抽出的公司名理论上在原标题里；若不在，视为未核对
    const n = normalizeForMatch(company);
    verified = n.length >= 2 && corpus.includes(n);
  }
  if (!verified) {
    // 红线：模型给的企业名在原文里找不到 → 不信，整条丢弃，不造线索
    return { ok: false, reason: '模型给出的企业名在原文里找不到（疑似编造，已丢弃）' };
  }

  let region = String(ext.region || '').trim().slice(0, 20);
  if (region && !normalizeForMatch(corpusRaw).includes(normalizeForMatch(region))) region = '';

  let industry = String(ext.industry || '').trim().slice(0, 30);
  if (industry.length > 20) industry = industry.slice(0, 20);

  let website = String(ext.website || '').trim().slice(0, 120);
  if (website) {
    const dom = website.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].toLowerCase();
    if (!dom || !corpusRaw.toLowerCase().includes(dom)) website = '';
  }

  let contact = String(ext.contact || '').trim().slice(0, 80);
  if (contact) {
    const d = digitsOnly(contact);
    if (d.length >= 7 ? !corpusDigits.includes(d) : !corpusRaw.includes(contact)) contact = '';
  }

  let signalType = String(ext.signal_type || '其他').trim();
  if (!SIGNAL_TYPES.has(signalType)) signalType = '其他';

  let summary = String(ext.summary || '').trim().slice(0, 120);
  if (!summary) summary = String(item.snippet || item.title || '').slice(0, 80);
  let demand = String(ext.demand || '').trim().slice(0, 100);
  if (demand && !/^推断/.test(demand)) demand = '推断：' + demand;

  const confidence = clamp(Number(ext.confidence) || 0.5, 0, 1);

  return {
    ok: true,
    data: { company, region, industry, website, contact, signal_type: signalType, summary, demand, confidence, company_verified: verified },
  };
}

/** 抽取单条检索结果（含校验） */
async function extractItem(cfg, item) {
  const raw = await chat(cfg, buildExtractMessages(item), { temperature: 0.1, maxTokens: 600 });
  const ext = parseJsonLoose(raw);
  const v = validateExtract(ext, item);
  return { ...v, raw: ext };
}

module.exports = { LlmError, chat, testConnection, buildExtractMessages, parseJsonLoose, validateExtract, extractItem, extractCompanyFromTitle, apiUrl };
