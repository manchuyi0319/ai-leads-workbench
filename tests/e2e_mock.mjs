// tests/e2e_mock.mjs —— 端到端验证：真实 360 搜索 + 抓正文 + 本地假模型（模拟抽取），只在临时数据目录跑
// 用法：node tests/e2e_mock.mjs [--fetch 6] [--max 18]
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const home = process.env.ALW_HOME || fs.mkdtempSync(path.join(os.tmpdir(), 'alw-e2e-'));
process.env.ALW_HOME = home;

const { saveConfig } = require('../src/config.js');
const pipeline = require('../src/pipeline.js');
const store = require('../src/store.js');

function mockExtract(prompt) {
  const title = (prompt.match(/标题：([^\n]*)/) || [])[1] || '';
  const snippet = (prompt.match(/检索摘要：([^\n]*)/) || [])[1] || '';
  const text = `${title} ${snippet}`;
  let company = '';
  const m = text.match(/([\u4e00-\u9fa5A-Za-z0-9（）()·]{2,28}?(?:股份有限公司|有限责任公司|有限公司|集团))/);
  if (m) company = m[1];
  if (!company && /招标|采购|项目/.test(title)) {
    const p = title.split(/AI|人工智能|智能体|大模型|项目|招标|采购|公告/)[0].replace(/[【】\[\]（）()"“”《》\s\-—_]/g, '');
    if (p.length >= 2 && p.length <= 14) company = p;
  }
  if (!company) return { is_lead: false };
  const isJob = /招聘|诚聘|急聘/.test(title);
  const isBid = /招标|采购|中标/.test(title);
  return {
    is_lead: true,
    company,
    region: /长沙/.test(text) ? '长沙' : (/株洲/.test(text) ? '株洲' : ''),
    industry: /机电|机械|制造|设备/.test(text) ? '制造业' : (/园区|科技|信息|数字/.test(text) ? '科技服务' : ''),
    signal_type: isJob ? '招聘' : (isBid ? '招标' : '动态'),
    summary: title.replace(/\s+/g, ' ').slice(0, 58),
    demand: '推断：有 AI 智能体相关需求',
    website: '',
    contact: '',
    confidence: 0.8,
  };
}

const fakeLlm = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const user = (JSON.parse(body).messages || []).map((x) => x.content).join('\n');
    let content;
    if (/连通性|连接正常/.test(user)) content = '连接正常';
    else content = JSON.stringify(mockExtract(user));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
  });
});

const argv = process.argv.slice(2);
const arg = (name, def) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : def; };

await new Promise((r) => fakeLlm.listen(0, '127.0.0.1', r));
const port = fakeLlm.address().port;
console.log('mock llm on', port, '| data dir', home);

saveConfig({
  llm: { base_url: `http://127.0.0.1:${port}`, model: 'mock', api_key: 'mock-key' },
  profile: { company: '湖南创芯科技', service: 'AI 智能体定制开发 / AIGC 企业内训', city: '长沙', wechat: 'test_wx', phone: '', price_hint: '3 万起' },
  search: { pages: 1, max_results: arg('--max', 16), max_fetch: arg('--fetch', 6) },
});

const t0 = Date.now();
const task = pipeline.startTask({ templates: ['招聘', '招标'], city: '长沙', pages: 1, max_results: arg('--max', 16), max_fetch: arg('--fetch', 6) });

// 轮询直到结束
while (true) {
  await new Promise((r) => setTimeout(r, 800));
  const t = pipeline.getTask();
  if (t.status !== 'running') {
    console.log('\n=== 任务结束 ===', t.status, `(${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    console.log('summary:', t.summary || '');
    console.log('counts:', JSON.stringify(t.counts));
    console.log('\n--- 日志（最后 30 条）---');
    for (const l of t.logs.slice(-30)) console.log(`[${l.level}] ${l.msg}`);
    break;
  }
}

const leads = store.listLeads();
console.log(`\n=== 线索库 ${leads.length} 条 ===`);
for (const l of leads) {
  console.log(`- [${l.priority_label} ${l.priority}] ${l.company} | ${l.signal_type} | ${l.region || '?'} | ${l.industry || '?'} | signals=${l.signals.length} | ${l.reasons.join('；')}`);
  console.log(`    摘要：${l.summary}`);
  console.log(`    链接：${l.signals[0].url}`);
}
console.log('\nDATA_DIR=' + home);
fakeLlm.close();
process.exit(0);
