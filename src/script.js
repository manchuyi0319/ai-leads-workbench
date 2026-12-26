'use strict';
// src/script.js —— 触达话术草稿（确定性模板，不用大模型；只用配置里人填过的事实）
// 红线：没填的微信/电话/价格，话术里绝不出现、也不替用户编。

function contactLine(profile) {
  const parts = [];
  if (profile.wechat) parts.push(`微信：${profile.wechat}`);
  if (profile.phone) parts.push(`电话：${profile.phone}`);
  return parts.join('；');
}

function clip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/**
 * @param {object} lead 线索
 * @param {object} profile 我在设置里填的业务信息
 * @returns {{text:string, missing:string[], note:string}}
 */
function buildScript(lead, profile = {}) {
  const company = lead.company || '贵司';
  const summary = clip(lead.summary, 60);
  const service = String(profile.service || '').trim();
  const self = String(profile.company || '').trim();
  const contact = contactLine(profile);
  const missing = [];
  if (!profile.wechat) missing.push('微信');
  if (!profile.phone) missing.push('电话');
  if (!service) missing.push('主营业务');

  const intro = self ? `我们是${self}，${service || '做 AI 相关服务'}。` : `${service || '我们做 AI 智能体定制开发 / AIGC 企业内训'}。`;
  let text = '';

  if (lead.signal_type === '招聘') {
    text = [
      `${company} 您好，看到贵司近期在招 AI 相关岗位${summary ? `（${summary}）` : ''}。`,
      intro,
      '如果编制一时难到位，或者想先把项目跑起来，我们可以先聊 10 分钟，看看能不能补上这块。',
    ].join('');
  } else if (lead.signal_type === '招标') {
    text = [
      `${company} 您好，看到「${summary || '贵司近期有 AI 相关采购项目'}」。`,
      intro,
      '如有需要，我们可以先给一份落地方案和报价思路，供您比选。',
    ].join('');
  } else {
    text = [
      `${company} 您好，看到贵司在关注${summary ? `「${summary}」` : ' AI 智能体 / AIGC 方向'}。`,
      intro,
      '如果正在评估怎么落地，我们可以先给一份简短的落地路径参考，不收费。',
    ].join('');
  }
  if (contact) text += `\n${contact}`;

  const note = missing.length
    ? `还没填：${missing.join('、')}。话术里不会出现编造的联系方式，填好后自动带上。`
    : (profile.price_hint ? `报价口径（只在对方问价时用）：${clip(profile.price_hint, 80)}` : '价格未填，话术里不提价格。');

  return { text, missing, note };
}

module.exports = { buildScript };
