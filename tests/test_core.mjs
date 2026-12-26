// tests/test_core.mjs —— 核心逻辑单元测试（node --test tests/）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'alw-test-'));
process.env.ALW_HOME = tmpHome;

const { parse360, sourceName } = require('../src/search.js');
const { validateExtract, extractCompanyFromTitle, parseJsonLoose, buildExtractMessages } = require('../src/llm.js');
const { scoreLead } = require('../src/score.js');
const { buildScript } = require('../src/script.js');
const { buildXlsx, toCsv, makeZip } = require('../src/export.js');
const { buildQueries } = require('../src/pipeline.js');
const { normalizeCompany, htmlToText } = require('../src/util.js');
const store = require('../src/store.js');

test('parse360 解析标题/链接/摘要，并过滤站内聚合页', () => {
  const html = `
  <ul>
    <li class="res-list" data-xyz="1"><h3 class="res-title"><a href="https://www.so.com/link?m=abc" data-mdurl="x">AI智能体应用工程师招聘_长沙全程数字机电科技有限公司招聘 - 智联招聘</a></h3><p class="res-desc" data-result-type="normal" data-result-pos="1">岗位职责：1. 智能体开发，&nbsp;要求 2 年经验</p></li>
    <li class="res-list"><h3 class="res-title"><a href="http://news.so.com/ns?q=ai">AI智能体 招标 最新消息</a></h3><p>聚合页</p></li>
    <li class="res-list"><h3 class="res-title"><a href="https://www.liepin.com/a/1.shtml">长沙 AI开发工程师招聘-猎聘</a></h3><p>岗位职责...</p></li>
  </ul>`;
  const items = parse360(html);
  assert.equal(items.length, 2);
  assert.match(items[0].title, /长沙全程数字机电科技有限公司/);
  assert.equal(items[0].href, 'https://www.so.com/link?m=abc');
  assert.match(items[0].snippet, /智能体开发/);
  assert.equal(items[1].href, 'https://www.liepin.com/a/1.shtml');
});

test('sourceName 按域名识别来源', () => {
  assert.equal(sourceName('https://www.liepin.com/a/1.shtml', 'x'), '猎聘');
  assert.equal(sourceName('https://www.zhaopin.com/job/1', 'x'), '智联招聘');
  assert.equal(sourceName('http://www.ccgp.gov.cn/cggg/1.htm', 'x'), '中国政府采购网');
  assert.equal(sourceName('https://example.com/a', '公司官网 - 示例科技'), '示例科技');
});

test('extractCompanyFromTitle 能从招聘标题里抽出公司全称', () => {
  assert.equal(extractCompanyFromTitle('AI智能体应用工程师招聘_长沙全程数字机电科技有限公司招聘 - 智联招聘'), '长沙全程数字机电科技有限公司');
  assert.equal(extractCompanyFromTitle('【长沙 AI智能体系统架构师招聘】-猎头顾问长沙招聘信息-猎聘'), '');
});

test('validateExtract：企业名必须在原文中出现（不编造）', () => {
  const item = {
    title: 'AI智能体应用工程师招聘_长沙全程数字机电科技有限公司招聘 - 智联招聘',
    snippet: '岗位职责：负责企业智能体应用开发，工作地点长沙。',
    url: 'https://www.zhaopin.com/job/1',
    source: '智联招聘',
  };
  // 模型编造的企业名 → 会被原文事实校验拦下；标题里能抽到真实公司名则回退到标题抽取
  const ok = validateExtract({ is_lead: true, company: '不存在的假公司有限公司', region: '长沙', industry: '机电', signal_type: '招聘', summary: '在招 AI 智能体工程师', demand: '缺人', website: 'https://fake.com', contact: '13800138000', confidence: 0.8 }, item);
  assert.equal(ok.ok, true);
  assert.equal(ok.data.company, '长沙全程数字机电科技有限公司');
  assert.equal(ok.data.company_verified, true);
  // 编造的网址/电话（原文没有）必须被清空
  assert.equal(ok.data.website, '');
  assert.equal(ok.data.contact, '');
  assert.equal(ok.data.region, '长沙');
});

test('validateExtract：原文没有企业名且标题抽不出 → 丢弃', () => {
  const item = { title: 'AI智能体 招标公告的最新相关消息', snippet: '行业综述，无具体企业', url: 'https://news.example.com/a', source: '某媒体' };
  const r = validateExtract({ is_lead: true, company: '随便编的公司', region: '', industry: '', signal_type: '招标', summary: 'x', demand: 'y', confidence: 0.5 }, item);
  assert.equal(r.ok, false);
  assert.match(r.reason, /企业名/);
});

test('validateExtract：材料里真实出现的电话/官网保留；is_lead=false 直接跳过', () => {
  const item = {
    title: '某集团 AI 智能体平台采购项目招标公告',
    snippet: '采购人：株洲某某科技有限公司，联系电话 0731-88881234，官网 www.zzexample.com',
    url: 'https://www.qianlima.com/a/1',
    source: '千里马招标网',
  };
  const r = validateExtract({
    is_lead: true, company: '株洲某某科技有限公司', region: '株洲', industry: '科技',
    signal_type: '招标', summary: '发布 AI 智能体平台采购招标', demand: '有采购预算',
    website: 'www.zzexample.com', contact: '0731-88881234', confidence: 0.9,
  }, item);
  assert.equal(r.ok, true);
  assert.equal(r.data.contact, '0731-88881234');
  assert.ok(r.data.website.includes('zzexample.com'));
  assert.ok(r.data.demand.startsWith('推断：'));

  const no = validateExtract({ is_lead: false }, item);
  assert.equal(no.ok, false);
  assert.match(no.reason, /不是线索/);
});

test('parseJsonLoose 兼容 ```json 包裹与前后废话', () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('结果如下：{"a":2,"b":"x"} 完毕'), { a: 2, b: 'x' });
});

test('buildExtractMessages 把正文与禁止编造的规则带进 prompt', () => {
  const msgs = buildExtractMessages({ title: 'T', url: 'U', snippet: 'S', pageText: '正文内容', source: '猎聘' });
  assert.equal(msgs.length, 2);
  assert.match(msgs[0].content, /绝对不允许编造/);
  assert.match(msgs[1].content, /正文内容/);
});

test('scoreLead：本地+已核对+AI 信号分数高；未核对/外地分低', () => {
  const base = { company: '长沙某某科技有限公司', region: '长沙', industry: '机电制造', summary: '在招 AI 智能体应用工程师', signals: [{ type: '招聘', title: 'AI智能体 招聘', summary: '在招 AI 智能体工程师' }] };
  const mid = scoreLead({ ...base, company_verified: true }, { city: '长沙' });
  assert.equal(mid.label, '中');
  assert.ok(mid.priority >= 60 && mid.priority < 85);
  const high = scoreLead({ ...base, company_verified: true, signal_type: '招标', region: '长沙', summary: '发布 AI 智能体项目招标公告，预算 120 万元' }, { city: '长沙' });
  assert.equal(high.label, '高');
  assert.ok(high.priority >= 85);
  const bad = scoreLead({ ...base, company_verified: false, region: '北京' }, { city: '长沙' });
  assert.equal(bad.label, '低');
  assert.ok(bad.priority < mid.priority);
  // 同企业多条信号加分
  const multi = scoreLead({ ...base, company_verified: true, signals: [{ type: '招聘' }, { type: '招标' }] }, { city: '长沙' });
  assert.ok(multi.priority > mid.priority);
});

test('buildScript：没填联系方式/价格时绝不出现；填了才带', () => {
  const lead = { company: '长沙某某科技有限公司', signal_type: '招聘', summary: '在招 AI 智能体应用工程师' };
  const s1 = buildScript(lead, { service: 'AI 智能体定制开发', wechat: '', phone: '', price_hint: '' });
  assert.ok(!/微信：|电话：/.test(s1.text));
  assert.ok(!/元|万/.test(s1.text));
  assert.ok(s1.missing.includes('微信'));
  const s2 = buildScript(lead, { service: 'AI 智能体定制开发', wechat: 'laochen_ai', phone: '13800001111', price_hint: '3 万起' });
  assert.match(s2.text, /微信：laochen_ai/);
  assert.match(s2.text, /电话：13800001111/);
  assert.ok(!/3 万起/.test(s2.text), '报价不写进开场话术');
  assert.equal(s2.missing.length, 0);
});

test('buildQueries：按模板生成检索词，拼城市；支持补充关键词', () => {
  const qs = buildQueries({ templates: ['招聘', '招标'], city: '长沙', extra: '园区，智能制造' });
  assert.ok(qs.some((q) => q.template === '招聘' && q.query.includes('长沙') && q.query.includes('AI智能体')));
  assert.ok(qs.some((q) => q.template === '招标' && q.query.includes('招标')));
  assert.equal(qs.filter((q) => q.template === '自定义').length, 2);
  assert.ok(qs.find((q) => q.query.includes('园区')).query.startsWith('长沙 '));
});

test('store：同企业多条信号合并为一条并保留多条 signals', () => {
  const runId = 'run_test';
  const a = store.upsertLead({
    company: '长沙全程数字机电科技有限公司', company_verified: true, region: '长沙', industry: '机电',
    summary: '在招 AI 智能体工程师', demand: '推断：缺人',
    signal: { type: '招聘', title: '招聘1', url: 'https://a.example.com/1', source: '智联招聘' },
  }, runId);
  assert.equal(a.merged, false);
  const b = store.upsertLead({
    company: '长沙全程数字机电科技有限公司', company_verified: true, region: '长沙', industry: '',
    summary: '发布智能体采购招标', demand: '',
    signal: { type: '招标', title: '招标1', url: 'https://b.example.com/2', source: '招标网' },
  }, runId);
  assert.equal(b.merged, true);
  assert.equal(b.lead.id, a.lead.id);
  assert.equal(b.lead.signals.length, 2);
  const listed = store.listLeads();
  assert.equal(listed.length, 1);
  // 状态与备注更新
  const up = store.updateLead(a.lead.id, { status: 'contacted', note: '已打电话' });
  assert.equal(up.status, 'contacted');
  assert.equal(up.note, '已打电话');
  // 删除
  assert.equal(store.deleteLead(a.lead.id), true);
  assert.equal(store.listLeads().length, 0);
});

test('export：生成合法 zip 结构与 xlsx 必需文件，CSV 有 BOM', () => {
  const leads = [{
    id: 'l1', company: '测试科技有限公司', priority: 88, priority_label: '高', signal_type: '招标',
    region: '长沙', industry: '制造', demand: '推断：有需求', summary: '招标 "AI智能体" 项目',
    website: '', contact: '', status: 'new', note: '', reasons: ['a', 'b'],
    created_at: '2026-12-26T08:00:00.000Z', updated_at: '2026-12-26T08:00:00.000Z',
    signals: [{ type: '招标', title: 't', url: 'https://x.example.com/a?x=1&y=2', source: '招标网' }],
  }];
  const zbuf = buildXlsx(leads);
  assert.equal(zbuf.slice(0, 4).toString('hex'), '504b0304');
  assert.ok(zbuf.includes(Buffer.from('xl/worksheets/sheet1.xml')));
  assert.ok(zbuf.includes(Buffer.from('[Content_Types].xml')));
  assert.ok(zbuf.includes(Buffer.from('xl/workbook.xml')));
  const csv = toCsv(leads);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.match(csv, /测试科技有限公司/);
  assert.match(csv, /招标/);
  // 通用 zip 写入器
  const z = makeZip([{ name: 'a.txt', data: 'hello' }]);
  assert.equal(z.slice(0, 2).toString(), 'PK');
});

test('htmlToText 去标签并解码实体', () => {
  assert.equal(htmlToText('<div>你好&nbsp;<b>世界</b><script>x=1</script></div>'), '你好 世界');
});

test('normalizeCompany 忽略后缀与空格', () => {
  assert.equal(normalizeCompany('长沙某某科技有限公司'), normalizeCompany('长沙某某科技 股份有限公司'));
  assert.notEqual(normalizeCompany('长沙某某科技有限公司'), normalizeCompany('长沙另一家科技有限公司'));
});

test.after(() => {
  try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch (e) {}
});
