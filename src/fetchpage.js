'use strict';
// src/fetchpage.js —— 抓取公开网页正文（纯 HTTP，不带登录态、不执行 JS）
const { htmlToText } = require('./util');
const { UA } = require('./search');

function detectCharset(contentType, buf) {
  const m = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType || '');
  if (m) return m[1].toLowerCase();
  const head = buf.slice(0, 4000).toString('latin1');
  const m2 = /<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(head);
  if (m2) return m2[1].toLowerCase();
  return 'utf-8';
}

function decodeBuf(buf, charset) {
  const cs = String(charset || 'utf-8').toLowerCase();
  const tryDecode = (enc) => {
    try { return new TextDecoder(enc).decode(buf); } catch (e) { return null; }
  };
  if (/^(gb2312|gbk|gb18030)$/.test(cs)) {
    return tryDecode('gb18030') || tryDecode('gbk') || tryDecode('utf-8') || buf.toString('utf8');
  }
  return tryDecode(cs) || tryDecode('utf-8') || buf.toString('utf8');
}

/**
 * 抓正文；失败返回 { ok:false, error }，不抛异常。
 * @returns {Promise<{ok:boolean,title?:string,text?:string,error?:string,finalUrl?:string}>}
 */
async function fetchPageText(url, { timeoutMs = 12000, maxChars = 8000 } = {}) {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const ct = res.headers.get('content-type') || '';
    if (ct && !/text\/html|application\/xhtml|text\/plain/i.test(ct)) {
      return { ok: false, error: '不是网页（' + ct.split(';')[0] + '）' };
    }
    let buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 2_500_000) buf = buf.slice(0, 2_500_000);
    const html = decodeBuf(buf, detectCharset(ct, buf));
    const tm = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = tm ? htmlToText(tm[1]).slice(0, 160) : '';
    const text = htmlToText(html).slice(0, maxChars);
    if (text.length < 40) return { ok: false, error: '正文为空或过短' };
    return { ok: true, title, text, finalUrl: res.url || url };
  } catch (e) {
    const msg = e && e.name === 'TimeoutError' ? '抓取超时' : String((e && e.message) || e);
    return { ok: false, error: msg };
  }
}

module.exports = { fetchPageText };
