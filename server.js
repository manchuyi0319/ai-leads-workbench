'use strict';
// server.js —— 本地 HTTP 服务：前端静态页 + JSON API（只监听 127.0.0.1）
const http = require('http');
const fs = require('fs');
const path = require('path');
const { getConfig, saveConfig, publicConfig, dataDir } = require('./src/config');
const store = require('./src/store');
const pipeline = require('./src/pipeline');
const llm = require('./src/llm');
const { exportLeads } = require('./src/export');
const { buildScript } = require('./src/script');

const WEB_DIR = path.join(__dirname, 'web');
const PKG = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('请求体不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(WEB_DIR, rel));
  if (!file.startsWith(WEB_DIR)) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(buf);
  });
}

function withScripts(lead) {
  let script = { text: '', missing: [], note: '' };
  try { script = buildScript(lead, getConfig().profile || {}); } catch (e) {}
  return { ...lead, script };
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const m = req.method || 'GET';

  if (m === 'GET' && p === '/api/health') return sendJson(res, 200, { ok: true, name: PKG.productName, version: PKG.version });

  if (m === 'GET' && p === '/api/config') return sendJson(res, 200, { ok: true, config: publicConfig() });

  if (m === 'POST' && p === '/api/config') {
    const body = await readBody(req);
    const saved = saveConfig(body);
    return sendJson(res, 200, { ok: true, config: publicConfig(saved) });
  }

  if (m === 'POST' && p === '/api/llm/test') {
    const body = await readBody(req);
    // 允许用页面上还没保存的临时配置测试
    const cfg = getConfig();
    if (body && body.llm) {
      if (body.llm.api_key) cfg.llm.api_key = String(body.llm.api_key).trim();
      if (body.llm.base_url) cfg.llm.base_url = String(body.llm.base_url).trim();
      if (body.llm.model) cfg.llm.model = String(body.llm.model).trim();
    }
    try {
      const r = await llm.testConnection(cfg);
      return sendJson(res, 200, { ok: true, ...r });
    } catch (e) {
      return sendJson(res, 200, { ok: false, error: String((e && e.message) || e) });
    }
  }

  if (m === 'GET' && p === '/api/leads') {
    const leads = store.listLeads().map(withScripts);
    return sendJson(res, 200, { ok: true, leads, stats: store.stats(), runs: store.listRuns().slice(0, 8) });
  }

  const leadMatch = p.match(/^\/api\/leads\/([\w-]+)$/);
  if (leadMatch && m === 'PATCH') {
    const body = await readBody(req);
    const lead = store.updateLead(leadMatch[1], body || {});
    if (!lead) return sendJson(res, 404, { ok: false, error: '线索不存在' });
    return sendJson(res, 200, { ok: true, lead: withScripts(lead), stats: store.stats() });
  }
  if (leadMatch && m === 'DELETE') {
    const ok = store.deleteLead(leadMatch[1]);
    return sendJson(res, ok ? 200 : 404, ok ? { ok: true, stats: store.stats() } : { ok: false, error: '线索不存在' });
  }

  if (m === 'POST' && p === '/api/task/start') {
    const body = await readBody(req);
    try {
      const task = pipeline.startTask(body || {});
      return sendJson(res, 200, { ok: true, task });
    } catch (e) {
      return sendJson(res, e && e.code === 'BUSY' ? 409 : 400, { ok: false, error: String((e && e.message) || e) });
    }
  }
  if (m === 'GET' && p === '/api/task') return sendJson(res, 200, { ok: true, task: pipeline.getTask() });
  if (m === 'POST' && p === '/api/task/cancel') return sendJson(res, 200, { ok: true, cancelled: pipeline.cancelTask() });

  if (m === 'GET' && p === '/api/runs') return sendJson(res, 200, { ok: true, runs: store.listRuns() });

  if (m === 'POST' && p === '/api/export') {
    const body = await readBody(req);
    const format = body && body.format === 'csv' ? 'csv' : 'xlsx';
    let leads = store.listLeads();
    if (Array.isArray(body && body.ids) && body.ids.length) {
      const set = new Set(body.ids);
      leads = leads.filter((l) => set.has(l.id));
    }
    if (!leads.length) return sendJson(res, 400, { ok: false, error: '没有可导出的线索' });
    try {
      const file = exportLeads(leads, format);
      return sendJson(res, 200, { ok: true, path: file, count: leads.length });
    } catch (e) {
      return sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
    }
  }

  if (m === 'GET' && p === '/api/app') {
    return sendJson(res, 200, { ok: true, name: PKG.productName, version: PKG.version, data_dir: dataDir() });
  }

  return sendJson(res, 404, { ok: false, error: '接口不存在' });
}

function startServer({ port = 17331, host = '127.0.0.1' } = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, `http://${host}:${port}`);
        if (url.pathname.startsWith('/api/')) {
          await handleApi(req, res, url);
        } else {
          serveStatic(res, url.pathname);
        }
      } catch (e) {
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: String((e && e.message) || e) });
        else { try { res.end(); } catch (_) {} }
      }
    });
    server.on('error', reject);
    server.listen(port, host, () => resolve({ server, url: `http://${host}:${port}/` }));
  });
}

module.exports = { startServer };

if (require.main === module) {
  const port = Number(process.env.ALW_PORT || 17331);
  startServer({ port, host: '127.0.0.1' })
    .then(({ url }) => {
      console.log(`AI获客工作台 本地服务已启动：${url}`);
      console.log(`数据目录：${dataDir()}`);
    })
    .catch((e) => {
      console.error('启动失败：', e && e.message);
      process.exit(1);
    });
}
