'use strict';
// src/score.js —— 线索优先级打分（0-98）。规则透明，理由回写到线索里给人看。

const SIGNAL_BASE = { 招标: 50, 招聘: 38, 动态: 28, 其他: 28 };

const AI_RX = /(智能体|agent|aigc|大模型|大语言模型|生成式|llm|多模态)/i;
const BID_RX = /(招标|采购|中标|预算|万元|公开招标|竞争性磋商)/;
const STRONG_RX = /(急招|高薪|多个岗位|若干名|扩招|新增岗位|诚聘|人才引进)/;
const INDUSTRY_RX = /(制造|工厂|机电|机械|医疗|医院|教育|学校|政务|政府|零售|门店|能源|电力|物流|地产|物业|金融|银行|汽车|餐饮|文旅|农业|化工|建材|园区|集团)/;

function textOf(lead) {
  const parts = [lead.company, lead.region, lead.industry, lead.summary, lead.demand];
  for (const s of lead.signals || []) parts.push(s.title, s.type, s.summary || '', s.snippet || '');
  return parts.filter(Boolean).join(' ');
}

/** @returns {{priority:number,label:'高'|'中'|'低',reasons:string[]}} */
function scoreLead(lead, profile = {}) {
  const text = textOf(lead);
  const reasons = [];
  const mainType = lead.signal_type || ((lead.signals || [])[0] || {}).type;
  let s = SIGNAL_BASE[mainType] || 36;

  if (lead.company_verified) {
    s += 14;
  } else {
    s -= 20;
    reasons.push('企业名未能在来源中核对，建议先核实');
  }

  const sigCount = (lead.signals || []).length;
  const types = new Set((lead.signals || []).map((x) => x.type));
  if (sigCount >= 2) {
    const bonus = Math.min(15, (sigCount - 1) * 5 + (types.size > 1 ? 5 : 0));
    s += bonus;
    reasons.push(`同一企业出现 ${sigCount} 条信号${types.size > 1 ? '（跨类型）' : ''}`);
  }

  if (AI_RX.test(text)) {
    s += 10;
    reasons.push('信号直指 AI 智能体 / AIGC');
  } else {
    s -= 18;
    reasons.push('信号与本业关联弱');
  }

  if (BID_RX.test(text)) {
    s += 7;
    reasons.push('有预算 / 采购口径');
  }
  if (STRONG_RX.test(text)) s += 4;

  const city = String(profile.city || '').trim();
  if (city) {
    const inRegion = (lead.region && (lead.region.includes(city) || city.includes(lead.region))) || text.includes(city);
    if (inRegion) {
      s += 14;
      reasons.push(`本地企业（${city}）`);
    } else if (lead.region) {
      s -= 6;
      reasons.push(`非本地（${lead.region}），可作备选`);
    }
  }

  if (INDUSTRY_RX.test(`${lead.industry || ''} ${text}`)) {
    s += 4;
    reasons.push('实体 / 机构类客户');
  }

  const priority = Math.max(0, Math.min(98, Math.round(s)));
  const label = priority >= 85 ? '高' : priority >= 60 ? '中' : '低';
  if (!reasons.length) reasons.push('基础匹配');
  return { priority, label, reasons };
}

module.exports = { scoreLead };
