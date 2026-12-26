'use strict';
// src/pipeline.js —— 一轮采集：搜索 → 还原链接 → 抓正文 → 模型抽取 → 校验去重打分 → 入库
const { getConfig } = require('./config');
const store = require('./store');
const { searchWeb, resolveUrl, sourceName } = require('./search');
const { fetchPageText } = require('./fetchpage');
const { extractItem } = require('./llm');
const { scoreLead } = require('./score');
const { uid, nowIso, sleep, hostOf } = require('./util');

const state = { task: null };

function clipQ(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

const QUERY_TEMPLATES = {
  '招聘': (c) => [
    clipQ(`${c} AI智能体 招聘`),
    clipQ(`${c} AIGC 招聘`),
    clipQ(`${c} 智能体开发 招聘`),
    clipQ(`${c} 大模型 应用 招聘`),
  ],
  '招标': (c) => [
    'AI智能体 招标公告',
    clipQ(`${c} 人工智能 项目 招标公告`),
    'AI智能体 采购项目 招标',
    clipQ(`${c} 大模型 招标公告`),
  ],
  '动态': (c) => [
    clipQ(`${c} 企业 AI智能体 应用`),
    '制造业 AI智能体 数字化转型',
  ],
};

function buildQueries({ templates = ['招聘', '招标'], city = '', extra = '' } = {}) {
  const c = String(city || '').trim();
  const out = [];
  for (const t of templates) {
    const gen = QUERY_TEMPLATES[t];
    if (!gen) continue;
    for (const q of gen(c)) if (q) out.push({ template: t, query: q });
  }
  const kws = String(extra || '').split(/[,，;；\n]+/).map((s) => s.trim()).filter(Boolean).slice(0, 4);
  for (const kw of kws) out.push({ template: '自定义', query: c && !kw.includes(c) ? `${c} ${kw}` : kw });
  return out;
}

function log(task, msg, level = 'info') {
  task.logs.push({ t: nowIso(), level, msg: String(msg).slice(0, 300) });
  if (task.logs.length > 240) task.logs = task.logs.slice(-240);
}

function snapshot(task) {
  if (!task) return null;
  return JSON.parse(JSON.stringify(task));
}

function getTask() {
  return snapshot(state.task);
}

function addCount(task, k, n = 1) {
  task.counts[k] = (task.counts[k] || 0) + n;
}

function pickBalanced(cands, max) {
  const groups = new Map();
  for (const c of cands) {
    const k = c.template || '';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  const lists = [...groups.values()];
  const out = [];
  let i = 0;
  while (out.length < max && lists.some((l) => l.length)) {
    for (const l of lists) {
      if (out.length >= max) break;
      if (l.length) out.push(l.shift());
    }
    i++;
    if (i > 500) break;
  }
  return out;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let idx = 0;
  const workers = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    while (true) {
      const i = idx++;
      if (i >= items.length) break;
      try { out[i] = await fn(items[i], i); } catch (e) { out[i] = { error: e }; }
    }
  });
  await Promise.all(workers);
  return out;
}

function fetchPriority(url) {
  const h = hostOf(url);
  if (/liepin\.com|zhaopin\.com|zhipin\.com|51job\.com|lagou\.com/.test(h)) return 3;
  if (/ccgp\.gov\.cn|chinabidding|qianlima\.com|bidcenter\.com\.cn|gov\.cn/.test(h)) return 3;
  if (/sohu\.com|163\.com|qq\.com|sina\.com|zhihu\.com|weixin\.qq\.com/.test(h)) return 2;
  return 1;
}

function startTask(opts = {}) {
  if (state.task && state.task.status === 'running') {
    const err = new Error('已有一轮采集在跑，等它结束再开始下一轮');
    err.code = 'BUSY';
    throw err;
  }
  const cfg = getConfig();
  const templates = Array.isArray(opts.templates) && opts.templates.length ? opts.templates.filter((t) => QUERY_TEMPLATES[t]) : ['招聘', '招标'];
  const city = opts.city !== undefined ? String(opts.city).trim() : String(cfg.profile.city || '').trim();
  const task = {
    id: uid('run'),
    status: 'running',
    started_at: nowIso(),
    finished_at: null,
    options: {
      templates,
      city,
      extra: String(opts.extra || '').trim(),
      pages: Math.max(1, Math.min(5, Number(opts.pages) || cfg.search.pages || 1)),
      max_results: Math.max(3, Math.min(60, Number(opts.max_results) || cfg.search.max_results || 24)),
      max_fetch: Math.max(0, Math.min(30, opts.max_fetch !== undefined ? Number(opts.max_fetch) : cfg.search.max_fetch)),
    },
    progress: { phase: 'search', done: 0, total: 0 },
    counts: { queries: 0, results: 0, resolved: 0, fetched: 0, extracted: 0, leads_new: 0, leads_merged: 0, skipped: 0, errors: 0 },
    logs: [],
    summary: '',
  };
  state.task = task;
  log(task, `开始采集：模板 ${templates.join(' / ')}，城市 ${city || '（不限）'}`, 'info');
  runTask(task, cfg).catch((e) => {
    task.status = 'error';
    task.finished_at = nowIso();
    task.summary = String((e && e.message) || e);
    log(task, '采集中断：' + task.summary, 'err');
    try { store.addRun(runRecord(task)); } catch (_) {}
  });
  return snapshot(task);
}

function cancelTask() {
  if (state.task && state.task.status === 'running') {
    state.task.cancel = true;
    log(state.task, '已收到取消请求，正在收尾…', 'warn');
    return true;
  }
  return false;
}

function runRecord(task) {
  return {
    id: task.id,
    started_at: task.started_at,
    finished_at: task.finished_at,
    status: task.status,
    options: task.options,
    counts: task.counts,
    summary: task.summary,
  };
}

async function runTask(task, cfg) {
  if (!cfg.llm.api_key) {
    throw new Error('还没有配置大模型 API Key：请先到「设置」填好，点「测试连接」通过后再开始采集');
  }
  const o = task.options;
  const queries = buildQueries({ templates: o.templates, city: o.city, extra: o.extra });
  task.counts.queries = queries.length;
  if (!queries.length) throw new Error('没有可用的检索词');

  // 1) 搜索
  const cands = [];
  const seenHref = new Set();
  task.progress = { phase: 'search', done: 0, total: queries.length };
  for (const q of queries) {
    if (task.cancel) break;
    for (let p = 1; p <= o.pages; p++) {
      if (task.cancel) break;
      try {
        const items = await searchWeb(q.query, { page: p });
        let added = 0;
        for (const it of items) {
          if (seenHref.has(it.href)) continue;
          seenHref.add(it.href);
          cands.push({ ...it, template: q.template, query: q.query });
          added++;
        }
        log(task, `搜索「${q.query}」第 ${p} 页：${items.length} 条结果${added ? '' : '（均重复）'}`);
      } catch (e) {
        addCount(task, 'errors');
        log(task, `搜索「${q.query}」第 ${p} 页失败：${(e && e.message) || e}`, 'warn');
      }
      await sleep(p < o.pages ? 900 : 500);
    }
    task.progress.done++;
  }
  task.counts.results = cands.length;
  log(task, `共收集 ${cands.length} 条候选结果，按模板均衡挑选，最多 ${o.max_results} 条进入模型抽取`);

  const picked = pickBalanced(cands.slice(), o.max_results);

  // 2) 还原真实链接
  task.progress = { phase: 'resolve', done: 0, total: picked.length };
  const resolved = [];
  const seenUrl = new Set();
  for (const c of picked) {
    if (task.cancel) break;
    let url = c.href;
    if (/so\.com\/link/.test(url)) {
      url = await resolveUrl(url);
      await sleep(200);
    }
    if (url && /^https?:\/\//i.test(url) && !seenUrl.has(url)) {
      seenUrl.add(url);
      resolved.push({ ...c, url, source: sourceName(url, c.title) });
      task.counts.resolved++;
    }
    task.progress.done++;
  }
  log(task, `已还原 ${resolved.length} 个真实链接`);

  // 3) 抓正文（按优先级取前 max_fetch 条）
  const fetchList = resolved.slice().sort((a, b) => fetchPriority(b.url) - fetchPriority(a.url)).slice(0, o.max_fetch);
  const fetchSet = new Set(fetchList.map((x) => x.url));
  task.progress = { phase: 'fetch', done: 0, total: fetchList.length };
  const fetched = await mapLimit(fetchList, 2, async (it) => {
    if (task.cancel) return it;
    const r = await fetchPageText(it.url, { timeoutMs: 12000, maxChars: 7000 });
    if (r.ok) {
      addCount(task, 'fetched');
      log(task, `抓取成功：${r.title || it.title}（${r.text.length} 字）`);
      return { ...it, pageText: r.text, pageTitle: r.title };
    }
    log(task, `抓取失败（只用摘要）：${(r && r.error) || '未知原因'} — ${it.url.slice(0, 80)}`, 'warn');
    return it;
  });

  // 4) 模型抽取（并发 2）
  // 用抓取结果替换同 url 的条目
  const byUrl = new Map();
  for (const x of fetched) if (x && x.url) byUrl.set(x.url, x);
  const finalList = resolved.map((r) => byUrl.get(r.url) || r);

  task.progress = { phase: 'extract', done: 0, total: finalList.length };
  const profile = cfg.profile || {};
  const results = await mapLimit(finalList, 2, async (it) => {
    if (task.cancel) return null;
    let r = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        r = await extractItem(cfg, it);
        break;
      } catch (e) {
        if (attempt === 0) await sleep(1500);
        else { r = { ok: false, reason: `模型调用失败：${(e && e.message) || e}` }; }
      }
    }
    task.progress.done++;
    if (!r || !r.ok) {
      addCount(task, 'skipped');
      log(task, `跳过「${it.title}」：${(r && r.reason) || '未识别'}`, 'warn');
      return null;
    }
    const d = r.data;
    addCount(task, 'extracted');
    const signal = {
      type: d.signal_type,
      title: it.title,
      url: it.url,
      source: it.source || sourceName(it.url, it.title),
      snippet: it.snippet || '',
      summary: d.summary,
      template: it.template || '',
      query: it.query || '',
      collected_at: nowIso(),
    };
    const up = store.upsertLead({
      company: d.company,
      region: d.region,
      industry: d.industry,
      website: d.website,
      contact: d.contact,
      demand: d.demand,
      summary: d.summary,
      company_verified: d.company_verified,
      signal,
    }, task.id);
    const sc = scoreLead(up.lead, profile);
    store.applyScore(up.lead.id, sc);
    if (up.merged) addCount(task, 'leads_merged');
    else addCount(task, 'leads_new');
    log(task, `${up.merged ? '合并线索' : '新增线索'}：${up.lead.company}（${d.signal_type}，${sc.label} ${sc.priority} 分）`, 'ok');
    return up.lead.id;
  });

  if (task.cancel) {
    task.status = 'cancelled';
    task.finished_at = nowIso();
    task.summary = '已取消（已抽到的线索已保留）';
    log(task, task.summary, 'warn');
  } else {
    task.status = 'done';
    task.finished_at = nowIso();
    task.summary = `新增 ${task.counts.leads_new} 条，合并 ${task.counts.leads_merged} 条，跳过 ${task.counts.skipped} 条`;
    log(task, `本轮完成：${task.summary}`, 'ok');
  }
  task.progress = { phase: 'done', done: finalList.length, total: finalList.length };
  store.addRun(runRecord(task));
  return results;
}

module.exports = { startTask, cancelTask, getTask, buildQueries, QUERY_TEMPLATES };
