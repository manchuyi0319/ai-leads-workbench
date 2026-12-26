/* web/app.js —— AI获客工作台 前端（原生 JS，无构建步骤） */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const esc = (s) => String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const STATUS_LABEL = { new: '待跟进', contacted: '已联系', following: '跟进中', won: '已成交', invalid: '无效' };
  const TYPE_COLOR = { 招聘: '#3f7fc4', 招标: '#8a5fc0', 动态: '#2f9e6e', 其他: '#93a09a' };
  const PHASE_LABEL = { search: '搜索公开网页', resolve: '还原真实链接', fetch: '抓取网页正文', extract: '模型抽取与核对', done: '完成' };

  const native = window.wbNative || null;

  const state = {
    page: 'dashboard',
    cfg: null,
    leads: [],
    stats: { total: 0, today_new: 0, high_open: 0, followed: 0, by_status: {}, by_type: {} },
    runs: [],
    task: null,
    filters: { q: '', type: 'all', prio: 'all', status: 'all' },
    selectedId: null,
    version: null,
    updateInfo: null,
    checking: false,
    updating: false,
    updateProgress: null,
    lastExport: null,
    testResult: null,
    collector: { templates: new Set(['招聘', '招标']), city: '', extra: '', pages: 1, max_results: 24, max_fetch: 8, advOpen: false },
    pollTimer: null,
  };

  // ---------------- 基础工具 ----------------

  function toast(msg, kind = '') {
    const root = $('#toast-root');
    if (!root) return;
    const el = document.createElement('div');
    el.className = 'toast ' + kind;
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; }, 2600);
    setTimeout(() => el.remove(), 3000);
  }

  async function api(path, opts = {}) {
    const init = { method: opts.method || 'GET', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, init);
    let j;
    try { j = await res.json(); } catch (e) { throw new Error('本地服务无响应'); }
    if (!res.ok || j.ok === false) throw new Error(j.error || ('请求失败 HTTP ' + res.status));
    return j;
  }

  function openExternal(url) {
    if (!/^https?:\/\//i.test(String(url || ''))) return;
    if (native) native.openExternal(url);
    else window.open(url, '_blank', 'noopener');
  }

  function reveal(path) {
    if (native) native.reveal(path);
    else toast('文件位置：' + path, 'ok');
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('已复制到剪贴板', 'ok');
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); toast('已复制到剪贴板', 'ok'); } catch (_) { toast('复制失败，请手动选择文本', 'err'); }
      ta.remove();
    }
  }

  const escUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? esc(u) : '#');

  // ---------------- 数据加载 ----------------

  async function loadConfig() {
    const r = await api('/api/config');
    state.cfg = r.config;
    if (!state.collector.city) state.collector.city = state.cfg.profile.city || '';
  }

  async function loadLeads() {
    const r = await api('/api/leads');
    state.leads = r.leads || [];
    state.stats = r.stats || state.stats;
    state.runs = r.runs || [];
    const c = $('#nav-lead-count');
    if (c) c.textContent = String(state.stats.total || 0);
  }

  async function loadTask() {
    try {
      const r = await api('/api/task');
      state.task = r.task || null;
      if (state.task && state.task.status === 'running') startPolling();
    } catch (e) { /* 忽略 */ }
  }

  async function refreshAll() {
    await Promise.all([loadConfig(), loadLeads()]);
  }

  // ---------------- 导航 ----------------

  const PAGE_META = {
    dashboard: { title: '总览', sub: '今天要跟的线索，一眼看清' },
    collect: { title: '新建采集', sub: '从公开信息里搜信号，跑一轮约 1–3 分钟' },
    leads: { title: '线索库', sub: '按优先级排序；点一行看详情、话术和跟进' },
    settings: { title: '设置', sub: '大模型、我的业务信息、版本更新' },
  };

  function go(page) {
    state.page = page;
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
    const meta = PAGE_META[page] || PAGE_META.dashboard;
    $('#page-title').textContent = meta.title;
    $('#page-sub').textContent = meta.sub;
    renderPage();
    $('.main').scrollTop = 0;
  }

  function renderPage() {
    const view = $('#view');
    if (state.page === 'dashboard') { view.innerHTML = dashboardHtml(); bindDashboard(); }
    else if (state.page === 'collect') { view.innerHTML = collectHtml(); bindCollect(); renderTaskPanel(); }
    else if (state.page === 'leads') { view.innerHTML = leadsHtml(); bindLeads(); renderLeadRows(); }
    else if (state.page === 'settings') { view.innerHTML = settingsHtml(); bindSettings(); updateUpdateUI(); }
  }

  // ---------------- 总览 ----------------

  function runTime(iso) {
    try {
      const d = new Date(iso);
      const p = (n) => String(n).padStart(2, '0');
      return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    } catch (e) { return ''; }
  }

  function dashboardHtml() {
    const s = state.stats || {};
    const open = state.leads.filter((l) => l.status !== 'invalid' && l.status !== 'won');
    const high = open.filter((l) => l.priority >= 85).sort((a, b) => b.priority - a.priority).slice(0, 6);
    const byType = s.by_type || {};
    const totalType = Math.max(1, (byType.招聘 || 0) + (byType.招标 || 0) + (byType.动态 || 0) + (byType.其他 || 0));

    const runsHtml = state.runs.length
      ? state.runs.slice(0, 6).map((r) => {
        const ok = r.status === 'done';
        return `<div class="run-item">
          <span class="l">${esc((r.options && r.options.templates || []).join(' / '))}${r.options && r.options.city ? ' · ' + esc(r.options.city) : ''}</span>
          <span class="r">${ok ? esc(r.summary || '') : (r.status === 'error' ? '中断' : '已取消')} · ${runTime(r.started_at)}</span>
        </div>`;
      }).join('')
      : '<div class="empty" style="padding:22px 0"><p>还没有采集记录。点右上角「新建采集」跑第一轮。</p></div>';

    const highHtml = high.length
      ? high.map((l) => `<div class="top-lead" data-id="${esc(l.id)}">
          <span class="tag ${esc(l.signal_type)}">${esc(l.signal_type)}</span>
          <span class="name">${esc(l.company)}</span>
          <span class="meta">${esc(l.region || l.industry || '')}</span>
          <span class="prio ${esc(l.priority_label)}"><b>${esc(l.priority)}</b></span>
        </div>`).join('')
      : `<div class="empty" style="padding:22px 10px"><h3>还没有高优先级线索</h3><p>${state.leads.length ? '继续采集或放宽城市范围试试。' : '先去「设置」填好模型 Key 和业务信息，然后新建一轮采集。'}</p></div>`;

    const bars = ['招聘', '招标', '动态', '其他'].map((k) => {
      const n = byType[k] || 0;
      return n ? `<i style="width:${(n / totalType * 100).toFixed(1)}%;background:${TYPE_COLOR[k]}"></i>` : '';
    }).join('');
    const legend = ['招聘', '招标', '动态', '其他'].map((k) =>
      `<span><i style="background:${TYPE_COLOR[k]}"></i>${k} ${byType[k] || 0}</span>`).join('');

    return `
    <div class="intro">
      <div>
        <h2>在公开信息里找客户，发送这一步交给你。</h2>
        <p>搜招聘、招标、行业动态里的 AI 智能体 / AIGC 信号 → 抓正文 → 模型抽取 → 去重打分入线索库 → 生成话术草稿。系统不自动发消息、不碰你的社交账号。</p>
      </div>
      <button class="btn on-dark" data-go="collect">＋ 新建采集</button>
    </div>

    <div class="stats">
      <div class="card stat"><div class="k">线索总数</div><div class="v">${s.total || 0}</div><div class="s">B 端企业线索池</div></div>
      <div class="card stat green"><div class="k">今日新增</div><div class="v">${s.today_new || 0}</div><div class="s">今天入库的企业</div></div>
      <div class="card stat high"><div class="k">高优先级待跟进</div><div class="v">${s.high_open || 0}</div><div class="s">85 分以上、未成交未失效</div></div>
      <div class="card stat"><div class="k">已跟进</div><div class="v">${s.followed || 0}</div><div class="s">已联系 / 跟进中 / 已成交${s.won ? '（成交 ' + s.won + '）' : ''}</div></div>
    </div>

    <div class="dash-grid">
      <div>
        <div class="card card-pad" style="margin-bottom:16px">
          <div class="section-title">流水线 <small>每一轮都走这四步</small></div>
          <div class="flow">
            <div class="flow-step"><div class="n">01</div><div class="t">搜公开网页</div><div class="d">招聘 / 招标 / 动态三类检索词，360 搜索</div></div>
            <div class="flow-step"><div class="n">02</div><div class="t">抓正文</div><div class="d">招聘页、招标页、新闻正文，纯 HTTP 只读</div></div>
            <div class="flow-step"><div class="n">03</div><div class="t">模型抽取</div><div class="d">企业名 / 地区 / 信号 / 需求推断，逐字段核对原文</div></div>
            <div class="flow-step"><div class="n">04</div><div class="t">入库打分</div><div class="d">同企业合并，按信号强度、本地、行业打分</div></div>
          </div>
        </div>
        <div class="card card-pad">
          <div class="section-title">最近采集 <small>保留最近 30 轮</small></div>
          <div class="run-list">${runsHtml}</div>
        </div>
      </div>
      <div>
        <div class="card card-pad" style="margin-bottom:16px">
          <div class="section-title">高优先级待跟进 <small>点一行看详情与话术</small></div>
          <div class="top-list">${highHtml}</div>
        </div>
        <div class="card card-pad">
          <div class="section-title">信号分布 <small>共 ${s.total || 0} 条</small></div>
          <div class="split-bars">${bars || '<i style="width:100%;background:#e4e0d5"></i>'}</div>
          <div class="legend">${legend}</div>
        </div>
      </div>
    </div>`;
  }

  function bindDashboard() {
    $$('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
    $$('.top-lead').forEach((el) => el.addEventListener('click', () => openDrawer(el.dataset.id)));
  }

  // ---------------- 新建采集 ----------------

  function collectHtml() {
    const c = state.collector;
    const hasKey = !!(state.cfg && state.cfg.llm && state.cfg.llm.api_key_set);
    const tpls = [
      { k: '招聘', tt: '招聘信号', td: '企业在招 AI 智能体 / AIGC / 大模型岗位：有预算、缺人手，可能外包或内训。', ex: '长沙 AI智能体 招聘' },
      { k: '招标', tt: '招标信号', td: 'AI 智能体 / 人工智能项目的招标、采购公告：需求已立项，有金额。', ex: 'AI智能体 招标公告' },
      { k: '动态', tt: '行业动态', td: '企业数字化转型、AI 落地的公开报道：正在找服务商。', ex: '制造业 AI智能体 数字化转型' },
    ];
    return `
    <div class="${hasKey ? '' : 'key-warn'}" style="${hasKey ? 'display:none' : 'margin-bottom:14px'}">
      <span>还没有填大模型 API Key，采集时没法抽取企业信息。</span>
      <button class="btn small" data-go="settings">去设置</button>
    </div>
    <div class="collect-grid">
      <div>
        <div class="section-title">选信号源 <small>可多选，检索词由模板自动生成</small></div>
        <div class="tpl-grid">
          ${tpls.map((t) => `<button type="button" class="tpl ${c.templates.has(t.k) ? 'on' : ''}" data-tpl="${t.k}">
            <span class="tick"></span>
            <div class="tt"><span class="tag ${t.k}">${t.k}</span>${t.tt}</div>
            <div class="td">${t.td}</div>
            <div class="ex">${t.ex}</div>
          </button>`).join('')}
        </div>

        <div class="card card-pad">
          <div class="section-title">采集范围</div>
          <div class="collect-form">
            <div class="row">
              <div class="field">
                <label for="c-city">城市（主攻本地）</label>
                <input class="input" id="c-city" placeholder="如 长沙；留空 = 不限地区" value="${esc(c.city)}" />
                <div class="hint">会拼进检索词，也用于优先级打分</div>
              </div>
              <div class="field">
                <label for="c-extra">补充关键词（选填）</label>
                <input class="input" id="c-extra" placeholder="如 智能制造、园区，用逗号隔开" value="${esc(c.extra)}" />
                <div class="hint">最多 4 个，每个单独搜一次</div>
              </div>
            </div>

            <button type="button" class="adv-toggle" id="c-adv-toggle">${c.advOpen ? '收起高级选项 ▴' : '高级选项（页数 / 条数 / 抓正文）▾'}</button>
            <div class="adv-box" id="c-adv" ${c.advOpen ? '' : 'hidden'}>
              <div class="field"><label for="c-pages">每个检索词翻几页</label><input class="input" type="number" min="1" max="5" id="c-pages" value="${esc(c.pages)}" /><div class="hint">1 页约 10 条结果</div></div>
              <div class="field"><label for="c-max">最多抽多少条</label><input class="input" type="number" min="3" max="60" id="c-max" value="${esc(c.max_results)}" /><div class="hint">越多越慢、消耗模型越多</div></div>
              <div class="field"><label for="c-fetch">最多抓几页正文</label><input class="input" type="number" min="0" max="30" id="c-fetch" value="${esc(c.max_fetch)}" /><div class="hint">其余只用搜索摘要</div></div>
            </div>

            <div class="actions-row">
              <button class="btn primary big" id="btn-start">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h13M13 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                开始采集
              </button>
              <span class="muted" style="font-size:12px">只读公开网页；不发消息、不登录任何社交账号。</span>
            </div>
          </div>
        </div>
      </div>

      <div id="task-panel"></div>
    </div>`;
  }

  function bindCollect() {
    $$('[data-go]').forEach((b) => b.addEventListener('click', () => go(b.dataset.go)));
    $$('.tpl').forEach((el) => el.addEventListener('click', () => {
      const k = el.dataset.tpl;
      if (state.collector.templates.has(k)) state.collector.templates.delete(k);
      else state.collector.templates.add(k);
      el.classList.toggle('on', state.collector.templates.has(k));
      renderTaskPanel();
    }));
    const adv = $('#c-adv');
    $('#c-adv-toggle').addEventListener('click', () => {
      state.collector.advOpen = adv.hidden;
      adv.hidden = !state.collector.advOpen;
      $('#c-adv-toggle').textContent = state.collector.advOpen ? '收起高级选项 ▴' : '高级选项（页数 / 条数 / 抓正文）▾';
    });
    $('#btn-start').addEventListener('click', startCollect);
    $('#task-panel').addEventListener('click', (e) => {
      const t = e.target.closest('[data-act]');
      if (!t) return;
      if (t.dataset.act === 'cancel') cancelTask();
      if (t.dataset.act === 'go-leads') go('leads');
    });
  }

  function collectOptionsFromForm() {
    const c = state.collector;
    c.city = ($('#c-city') ? $('#c-city').value : '').trim();
    c.extra = ($('#c-extra') ? $('#c-extra').value : '').trim();
    if ($('#c-pages')) c.pages = Math.max(1, Math.min(5, Number($('#c-pages').value) || 1));
    if ($('#c-max')) c.max_results = Math.max(3, Math.min(60, Number($('#c-max').value) || 24));
    if ($('#c-fetch')) c.max_fetch = Math.max(0, Math.min(30, Number($('#c-fetch').value) || 0));
    return c;
  }

  async function startCollect() {
    const c = collectOptionsFromForm();
    if (!c.templates.size) { toast('至少选一个信号源', 'err'); return; }
    if (!state.cfg || !state.cfg.llm.api_key_set) { toast('请先在设置里填好大模型 API Key', 'err'); go('settings'); return; }
    try {
      const r = await api('/api/task/start', {
        method: 'POST',
        body: { templates: [...c.templates], city: c.city, extra: c.extra, pages: c.pages, max_results: c.max_results, max_fetch: c.max_fetch },
      });
      state.task = r.task;
      startPolling();
      renderTaskPanel();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  async function cancelTask() {
    try { await api('/api/task/cancel', { method: 'POST' }); toast('正在取消…'); } catch (e) { toast(e.message, 'err'); }
  }

  function renderTaskPanel() {
    const host = $('#task-panel');
    if (!host) return;
    const t = state.task;
    if (!t) {
      host.innerHTML = `<div class="card card-pad">
        <div class="section-title">这一轮会做什么</div>
        <div class="flow" style="grid-template-columns:1fr 1fr">
          <div class="flow-step"><div class="n">1</div><div class="t">搜索</div><div class="d">按所选模板生成检索词，逐个搜公开网页</div></div>
          <div class="flow-step"><div class="n">2</div><div class="t">抓正文</div><div class="d">还原真实链接，抓招聘页 / 招标页 / 新闻正文</div></div>
          <div class="flow-step"><div class="n">3</div><div class="t">抽取核对</div><div class="d">模型抽出企业信息，逐字段核对是否出现在原文</div></div>
          <div class="flow-step"><div class="n">4</div><div class="t">入库打分</div><div class="d">同企业合并信号，按规则打分，生成话术草稿</div></div>
        </div>
        <p class="muted" style="font-size:12px;margin:14px 0 0">跑完后在「线索库」查看结果。点任意一行能看到来源、理由和话术。</p>
      </div>`;
      return;
    }
    const running = t.status === 'running';
    const ph = (t.progress && t.progress.phase) || '';
    const pct = running ? (t.progress && t.progress.total ? Math.round(t.progress.done / t.progress.total * 100) : 4) : 100;
    let banner = '';
    if (running) {
      banner = `<div class="progress-head"><span class="ph">正在采集：${esc(PHASE_LABEL[ph] || ph)} ${t.progress && t.progress.total ? `(${t.progress.done}/${t.progress.total})` : ''}</span>
        <button class="btn small" data-act="cancel">取消</button></div>
        <div class="progress-track"><i style="width:${pct}%"></i></div>`;
    } else if (t.status === 'done') {
      banner = `<div class="done-banner">本轮完成：${esc(t.summary || '')}<button class="btn small primary" data-act="go-leads">去看线索库 →</button></div>`;
    } else if (t.status === 'cancelled') {
      banner = `<div class="done-banner error">已取消：${esc(t.summary || '')}</div>`;
    } else {
      banner = `<div class="done-banner error">采集中断：${esc(t.summary || '未知错误')}</div>`;
    }
    const logs = (t.logs || []).map((l) => `<div class="l"><span class="tm">${runTime(l.t).slice(6)}</span><span class="${esc(l.level)}">${esc(l.msg)}</span></div>`).join('');
    host.innerHTML = `<div class="card card-pad">
      <div class="section-title">运行日志 <small>${running ? '进行中' : '本轮结果'} · 共 ${(t.logs || []).length} 条</small></div>
      ${banner}
      <div class="log-panel" id="log-panel">${logs || '<span class="log-empty">等待开始…</span>'}</div>
    </div>`;
    const lp = $('#log-panel');
    if (lp) lp.scrollTop = lp.scrollHeight;
    const sb = $('#btn-start');
    if (sb) {
      sb.disabled = running;
      sb.innerHTML = running ? '<span class="spin"></span> 采集中…' : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h13M13 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"/></svg> 开始采集';
    }
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(pollTask, 1000);
  }

  function stopPolling() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  }

  async function pollTask() {
    try {
      const r = await api('/api/task');
      const prev = state.task;
      const wasRunning = prev && prev.status === 'running';
      state.task = r.task || null;
      if (state.page === 'collect') renderTaskPanel();
      if (wasRunning && state.task && state.task.status !== 'running') {
        stopPolling();
        const t = state.task;
        await loadLeads();
        if (t.status === 'done') toast('采集完成：' + (t.summary || ''), 'ok');
        else if (t.status === 'error') toast('采集中断：' + (t.summary || ''), 'err');
        if (state.page === 'dashboard') { $('#view').innerHTML = dashboardHtml(); bindDashboard(); }
        if (state.page === 'leads') { renderLeadRows(); }
      }
    } catch (e) { /* 本地服务偶发错误忽略，下轮再试 */ }
  }

  // ---------------- 线索库 ----------------

  function leadsHtml() {
    const f = state.filters;
    return `
    <div class="leads-toolbar">
      <div class="search">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="6.5"/><path d="M20 20l-3.8-3.8" stroke-linecap="round"/></svg>
        <input class="input" id="f-q" placeholder="搜企业 / 摘要 / 地区 / 行业" value="${esc(f.q)}" />
      </div>
      <div class="chips" id="f-type">
        ${[['all', '全部'], ['招聘', '招聘'], ['招标', '招标'], ['动态', '动态'], ['其他', '其他']].map(([k, label]) =>
          `<button class="chip ${f.type === k ? 'on' : ''}" data-type="${k}">${label}</button>`).join('')}
      </div>
      <select class="select" id="f-prio">
        <option value="all"${f.prio === 'all' ? ' selected' : ''}>全部优先级</option>
        <option value="高"${f.prio === '高' ? ' selected' : ''}>高（85+）</option>
        <option value="中"${f.prio === '中' ? ' selected' : ''}>中（60–84）</option>
        <option value="低"${f.prio === '低' ? ' selected' : ''}>低（&lt;60）</option>
      </select>
      <select class="select" id="f-status">
        <option value="all"${f.status === 'all' ? ' selected' : ''}>全部状态</option>
        ${Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}"${f.status === k ? ' selected' : ''}>${v}</option>`).join('')}
      </select>
      <div class="spacer"></div>
      <button class="btn small" id="btn-export-csv">导出 CSV</button>
      <button class="btn small primary" id="btn-export-xlsx">导出 Excel</button>
    </div>
    <div id="export-result" style="margin-bottom:10px"></div>
    <div class="card table-wrap">
      <table class="leads">
        <thead><tr>
          <th style="width:27%">企业 / 信号摘要</th>
          <th style="width:9%">类型</th>
          <th style="width:8%">地区</th>
          <th style="width:8%">行业</th>
          <th style="width:9%">优先级</th>
          <th style="width:8%">状态</th>
          <th style="width:9%">更新时间</th>
        </tr></thead>
        <tbody id="lead-rows"></tbody>
      </table>
      <div id="lead-empty" class="empty" hidden><h3>没有符合条件的线索</h3><p>换个筛选条件，或去「新建采集」跑一轮。</p></div>
    </div>
    <div class="muted" id="lead-count" style="margin-top:10px;font-size:12px"></div>`;
  }

  function bindLeads() {
    const q = $('#f-q');
    q.addEventListener('input', () => { state.filters.q = q.value; renderLeadRows(); });
    $$('#f-type .chip').forEach((b) => b.addEventListener('click', () => {
      state.filters.type = b.dataset.type;
      $$('#f-type .chip').forEach((x) => x.classList.toggle('on', x === b));
      renderLeadRows();
    }));
    $('#f-prio').addEventListener('change', (e) => { state.filters.prio = e.target.value; renderLeadRows(); });
    $('#f-status').addEventListener('change', (e) => { state.filters.status = e.target.value; renderLeadRows(); });
    $('#btn-export-xlsx').addEventListener('click', () => doExport('xlsx'));
    $('#btn-export-csv').addEventListener('click', () => doExport('csv'));
    $('#lead-rows').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (tr) openDrawer(tr.dataset.id);
    });
  }

  function filteredLeads() {
    const f = state.filters;
    const q = f.q.trim().toLowerCase();
    return state.leads.filter((l) => {
      if (f.type !== 'all' && l.signal_type !== f.type) return false;
      if (f.prio !== 'all' && l.priority_label !== f.prio) return false;
      if (f.status !== 'all' && l.status !== f.status) return false;
      if (q) {
        const hay = [l.company, l.summary, l.region, l.industry, l.demand, l.note, ...(l.signals || []).map((s) => s.title)].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderLeadRows() {
    const rows = $('#lead-rows');
    if (!rows) return;
    const list = filteredLeads();
    if (!list.length) {
      rows.innerHTML = '';
      const empty = $('#lead-empty');
      if (empty) {
        empty.hidden = false;
        empty.innerHTML = state.leads.length
          ? '<h3>没有符合条件的线索</h3><p>换个筛选条件，或去「新建采集」跑一轮。</p>'
          : '<h3>线索库还是空的</h3><p>先去「设置」填好模型 Key 和业务信息，再到「新建采集」跑第一轮。</p><button class="btn primary" id="empty-go">新建采集</button>';
        const b = $('#empty-go');
        if (b) b.addEventListener('click', () => go('collect'));
      }
    } else {
      const empty = $('#lead-empty');
      if (empty) empty.hidden = true;
      rows.innerHTML = list.map((l) => `
        <tr data-id="${esc(l.id)}">
          <td>
            <div class="co">${esc(l.company)}${l.company_verified ? '' : ' <span class="tag" style="background:var(--mid-bg);color:var(--mid)">待核实</span>'}</div>
            <span class="sub">${esc(l.summary)}</span>
          </td>
          <td><span class="tag ${esc(l.signal_type)}">${esc(l.signal_type)}</span></td>
          <td>${esc(l.region || '—')}</td>
          <td>${esc(l.industry || '—')}</td>
          <td><span class="prio ${esc(l.priority_label)}"><b>${esc(l.priority)}</b> ${esc(l.priority_label)}</span></td>
          <td><span class="status-pill ${esc(l.status)}">${esc(STATUS_LABEL[l.status] || l.status)}</span></td>
          <td class="t">${runTime(l.updated_at)}</td>
        </tr>`).join('');
    }
    const cnt = $('#lead-count');
    if (cnt) cnt.textContent = `共 ${state.leads.length} 条线索，当前筛选 ${list.length} 条。点击任意一行查看详情、来源与话术草稿。`;
    const nav = $('#nav-lead-count');
    if (nav) nav.textContent = String(state.leads.length);
  }

  async function doExport(format) {
    try {
      const list = filteredLeads();
      const ids = list.length ? list.map((l) => l.id) : undefined;
      const r = await api('/api/export', { method: 'POST', body: { format, ids } });
      state.lastExport = { path: r.path, count: r.count, format };
      renderExportResult();
      toast(`已导出 ${r.count} 条（${format.toUpperCase()}）`, 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  function renderExportResult() {
    const host = $('#export-result');
    if (!host || !state.lastExport) return;
    const e = state.lastExport;
    host.innerHTML = `<div class="done-banner">
      <span>已导出 ${e.count} 条到：<b>${esc(e.path)}</b></span>
      <button class="btn small" id="ex-open">打开文件</button>
      <button class="btn small" id="ex-reveal">打开所在文件夹</button>
    </div>`;
    $('#ex-open').addEventListener('click', () => native ? native.openPath(e.path) : toast(e.path));
    $('#ex-reveal').addEventListener('click', () => reveal(e.path));
  }

  // ---------------- 线索详情抽屉 ----------------

  function findLead(id) { return state.leads.find((l) => l.id === id) || null; }

  function openDrawer(id) {
    state.selectedId = id;
    renderDrawer();
  }

  function closeDrawer() {
    state.selectedId = null;
    const root = $('#drawer-root');
    root.hidden = true;
    root.innerHTML = '';
  }

  function renderDrawer() {
    const root = $('#drawer-root');
    const l = findLead(state.selectedId);
    if (!l) { closeDrawer(); return; }
    root.hidden = false;
    const sigs = l.signals || [];
    const sigHtml = sigs.map((s) => `
      <div class="sig">
        <div class="st"><span class="tag ${esc(s.type)}">${esc(s.type)}</span> ${esc(s.title)}</div>
        <div class="sm">${esc(s.source || '网页')}${s.collected_at ? ' · 采集于 ' + runTime(s.collected_at) : ''}${s.summary ? ' · ' + esc(s.summary) : ''}</div>
        ${s.snippet ? `<div class="sm">${esc(String(s.snippet).slice(0, 180))}${String(s.snippet).length > 180 ? '…' : ''}</div>` : ''}
        <div class="sl"><a href="#" data-url="${escUrl(s.url)}" class="open-url">查看原始网页 ↗</a></div>
      </div>`).join('');
    root.innerHTML = `
      <div class="drawer-mask" id="drawer-mask"></div>
      <aside class="drawer">
        <div class="drawer-head">
          <div style="flex:1;min-width:0">
            <div style="display:flex;gap:8px;align-items:center;margin-bottom:5px">
              <span class="prio ${esc(l.priority_label)}"><b>${esc(l.priority)}</b> ${esc(l.priority_label)}</span>
              <span class="tag ${esc(l.signal_type)}">${esc(l.signal_type)}</span>
              ${l.company_verified ? '<span class="muted" style="font-size:11.5px">✓ 企业名已核对</span>' : '<span class="tag" style="background:var(--mid-bg);color:var(--mid)">企业名待核实</span>'}
            </div>
            <h2>${esc(l.company)}</h2>
          </div>
          <button class="x" id="drawer-close" title="关闭">✕</button>
        </div>
        <div class="drawer-body">
          <div class="d-sec">
            <div class="h">为什么是这个分</div>
            <ul class="reasons">${(l.reasons || []).map((r) => `<li>${esc(r)}</li>`).join('') || '<li>基础匹配</li>'}</ul>
          </div>

          <div class="d-sec">
            <div class="h">基本信息</div>
            <dl class="d-meta">
              <dt>地区</dt><dd>${esc(l.region || '未识别')}</dd>
              <dt>行业</dt><dd>${esc(l.industry || '未识别')}</dd>
              <dt>官网</dt><dd>${l.website ? `<a href="#" data-url="${escUrl(l.website.match(/^https?:/) ? l.website : 'http://' + l.website)}" class="open-url">${esc(l.website)} ↗</a>` : '未识别'}</dd>
              <dt>联系方式</dt><dd>${esc(l.contact || '未识别（原文没有就不编）')}</dd>
              <dt>需求（推断）</dt><dd>${esc(l.demand || '—')}</dd>
              <dt>首次采集</dt><dd>${runTime(l.created_at)}</dd>
            </dl>
          </div>

          <div class="d-sec">
            <div class="h">来源信号（${sigs.length} 条）</div>
            ${sigHtml || '<div class="muted" style="font-size:12px">无</div>'}
          </div>

          <div class="d-sec">
            <div class="h">话术草稿 · 你自己发</div>
            <div class="script-box" id="script-text">${esc((l.script && l.script.text) || '')}</div>
            <div class="muted" style="font-size:11.5px;margin-top:8px">${esc((l.script && l.script.note) || '')}</div>
            <div class="d-actions" style="margin-top:10px">
              <button class="btn small" id="btn-copy-script">复制话术</button>
              <span class="muted" style="font-size:11.5px;align-self:center">只生成草稿，系统不会替你发送。</span>
            </div>
          </div>

          <div class="d-sec">
            <div class="h">跟进记录</div>
            <div class="field" style="margin-bottom:10px">
              <label for="d-status">状态</label>
              <select class="select" id="d-status">
                ${Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}"${l.status === k ? ' selected' : ''}>${v}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label for="d-note">备注</label>
              <textarea class="textarea" id="d-note" placeholder="比如：11-27 打电话没人接，明天再试；对方问过报价…">${esc(l.note || '')}</textarea>
            </div>
            <div class="d-actions" style="margin-top:10px">
              <button class="btn small primary" id="btn-save-lead">保存</button>
              <span class="grow"></span>
              <button class="btn small danger" id="btn-delete-lead">删除线索</button>
            </div>
          </div>
        </div>
      </aside>`;

    $('#drawer-close').addEventListener('click', closeDrawer);
    $('#drawer-mask').addEventListener('click', closeDrawer);
    $('#btn-copy-script').addEventListener('click', () => copyText((l.script && l.script.text) || ''));
    $('#btn-save-lead').addEventListener('click', async () => {
      try {
        const r = await api('/api/leads/' + encodeURIComponent(l.id), {
          method: 'PATCH',
          body: { status: $('#d-status').value, note: $('#d-note').value },
        });
        const i = state.leads.findIndex((x) => x.id === l.id);
        if (i >= 0) state.leads[i] = r.lead;
        state.stats = r.stats || state.stats;
        toast('已保存', 'ok');
        renderLeadRows();
        if (state.page === 'dashboard') { $('#view').innerHTML = dashboardHtml(); bindDashboard(); }
        renderDrawer();
      } catch (e) { toast(e.message, 'err'); }
    });
    $('#btn-delete-lead').addEventListener('click', async () => {
      if (!window.confirm(`确定删除「${l.company}」这条线索？删除后不可恢复。`)) return;
      try {
        await api('/api/leads/' + encodeURIComponent(l.id), { method: 'DELETE' });
        state.leads = state.leads.filter((x) => x.id !== l.id);
        closeDrawer();
        await loadLeads();
        renderLeadRows();
        if (state.page === 'dashboard') { $('#view').innerHTML = dashboardHtml(); bindDashboard(); }
        toast('已删除', 'ok');
      } catch (e) { toast(e.message, 'err'); }
    });
    $$('.open-url', root).forEach((a) => a.addEventListener('click', (e) => {
      e.preventDefault();
      openExternal(a.dataset.url);
    }));
  }

  // ---------------- 设置 ----------------

  function settingsHtml() {
    const cfg = state.cfg || { llm: {}, profile: {} };
    const llm = cfg.llm || {};
    const p = cfg.profile || {};
    const keyPh = llm.api_key_set ? `已保存：${llm.api_key_masked}（想换就粘贴新的）` : '粘贴你的 API Key，例如 sk-...';
    return `
    <div class="settings-grid">
      <div>
        <div class="card card-pad set-sec">
          <h3>大模型（抽取企业信息用）</h3>
          <p class="desc">抽取每一步都要调用模型。默认走 DeepSeek 的 OpenAI 兼容接口，其他兼容服务（如通义、Kimi、硅基流动）改 Base URL 和模型名即可。Key 只存在本机。</p>
          <div class="form-grid">
            <div class="field full">
              <label for="s-key">API Key</label>
              <input class="input" id="s-key" type="password" autocomplete="off" placeholder="${esc(keyPh)}" />
              <div class="hint">留空表示不修改已保存的 Key。</div>
            </div>
            <div class="field">
              <label for="s-base">Base URL</label>
              <input class="input" id="s-base" value="${esc(llm.base_url || 'https://api.deepseek.com')}" />
            </div>
            <div class="field">
              <label for="s-model">模型</label>
              <input class="input" id="s-model" value="${esc(llm.model || 'deepseek-chat')}" />
            </div>
          </div>
          <div class="inline-actions">
            <button class="btn primary" id="btn-save-llm">保存</button>
            <button class="btn" id="btn-test-llm">测试连接</button>
            <span class="test-result" id="test-result">${state.testResult ? esc(state.testResult.text) : ''}</span>
          </div>
        </div>

        <div class="card card-pad set-sec">
          <h3>我的业务信息（话术只用这里填的内容）</h3>
          <p class="desc">没填的字段不会出现在话术里，系统不会自己编微信、电话或价格。</p>
          <div class="form-grid">
            <div class="field full">
              <label for="p-service">主营业务 / 服务</label>
              <input class="input" id="p-service" value="${esc(p.service || '')}" placeholder="如：AI 智能体定制开发 / AIGC 企业内训" />
            </div>
            <div class="field">
              <label for="p-company">公司或个人名（选填）</label>
              <input class="input" id="p-company" value="${esc(p.company || '')}" placeholder="用来在话术里介绍自己" />
            </div>
            <div class="field">
              <label for="p-city">主攻城市</label>
              <input class="input" id="p-city" value="${esc(p.city || '')}" placeholder="如 长沙" />
            </div>
            <div class="field">
              <label for="p-wechat">微信（选填）</label>
              <input class="input" id="p-wechat" value="${esc(p.wechat || '')}" placeholder="不填 = 话术不带微信" />
            </div>
            <div class="field">
              <label for="p-phone">电话（选填）</label>
              <input class="input" id="p-phone" value="${esc(p.phone || '')}" placeholder="不填 = 话术不带电话" />
            </div>
            <div class="field full">
              <label for="p-price">报价口径（选填，仅作参考，不写进开场话术）</label>
              <textarea class="textarea" id="p-price" placeholder="如：智能体定制 3 万起；企业内训 8000/天">${esc(p.price_hint || '')}</textarea>
            </div>
          </div>
          <div class="inline-actions">
            <button class="btn primary" id="btn-save-profile">保存业务信息</button>
          </div>
        </div>
      </div>

      <div>
        <div class="card card-pad set-sec">
          <h3>版本与更新</h3>
          <p class="desc">和微单工坊同一套更新方式：查 GitHub Releases，下载新版本并自动替换重启；线索数据不受影响。</p>
          <div class="about-row"><span class="k">当前版本</span><span class="v" id="about-version">-</span></div>
          <div class="about-row"><span class="k">更新源</span><span class="v" id="about-repo">-</span></div>
          <div class="inline-actions">
            <button class="btn primary" id="btn-check-update">检查更新</button>
            <button class="btn" id="btn-shortcut">创建桌面快捷方式</button>
            <span class="test-result" id="update-hint"></span>
          </div>
          <div class="update-box" id="update-box"></div>
        </div>

        <div class="card card-pad set-sec">
          <h3>数据与隐私</h3>
          <p class="desc">线索库、配置、导出文件都在你本机这个目录里，不上传云端。</p>
          <div class="about-row"><span class="k">数据目录</span><span class="v" id="about-data">-</span></div>
          <div class="inline-actions">
            <button class="btn small" id="btn-open-data">打开数据目录</button>
            <button class="btn small" id="btn-reload">重新载入数据</button>
          </div>
        </div>

        <div class="card card-pad set-sec">
          <h3>关于</h3>
          <p class="desc">AI获客工作台 · 自用版。三条红线：不自动发消息；不编造价格与联系方式；不登录、不操作社交账号。</p>
        </div>
      </div>
    </div>`;
  }

  function bindSettings() {
    const v = state.version || {};
    const av = $('#about-version');
    if (av) av.textContent = 'v' + (v.version || '—') + (v.packaged ? '' : '（开发预览）');
    const ar = $('#about-repo');
    if (ar) ar.textContent = v.repo || '—';
    const ad = $('#about-data');
    if (ad) ad.textContent = v.dataDir || '—';
    if (state.testResult) {
      const tr = $('#test-result');
      if (tr) { tr.textContent = state.testResult.text; tr.className = 'test-result ' + (state.testResult.ok ? 'ok' : 'err'); }
    }

    $('#btn-save-llm').addEventListener('click', async () => {
      try {
        const r = await api('/api/config', {
          method: 'POST',
          body: { llm: { api_key: $('#s-key').value.trim(), base_url: $('#s-base').value.trim(), model: $('#s-model').value.trim() } },
        });
        state.cfg = r.config;
        $('#s-key').value = '';
        $('#s-key').placeholder = state.cfg.llm.api_key_set ? `已保存：${state.cfg.llm.api_key_masked}（想换就粘贴新的）` : '粘贴你的 API Key，例如 sk-...';
        toast('大模型设置已保存', 'ok');
      } catch (e) { toast(e.message, 'err'); }
    });

    $('#btn-test-llm').addEventListener('click', async () => {
      const tr = $('#test-result');
      tr.className = 'test-result';
      tr.textContent = '测试中…';
      try {
        const res = await fetch('/api/llm/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ llm: { api_key: $('#s-key').value.trim(), base_url: $('#s-base').value.trim(), model: $('#s-model').value.trim() } }),
        });
        const j = await res.json();
        state.testResult = j.ok
          ? { ok: true, text: `连接正常（${j.ms} ms）：${j.reply || ''}` }
          : { ok: false, text: (j.error || '连接失败') };
      } catch (e) {
        state.testResult = { ok: false, text: '测试失败：' + e.message };
      }
      tr.textContent = state.testResult.text;
      tr.className = 'test-result ' + (state.testResult.ok ? 'ok' : 'err');
    });

    $('#btn-save-profile').addEventListener('click', async () => {
      try {
        const r = await api('/api/config', {
          method: 'POST',
          body: {
            profile: {
              company: $('#p-company').value, service: $('#p-service').value, city: $('#p-city').value,
              wechat: $('#p-wechat').value, phone: $('#p-phone').value, price_hint: $('#p-price').value,
            },
          },
        });
        state.cfg = r.config;
        state.collector.city = state.cfg.profile.city || state.collector.city;
        toast('业务信息已保存（新话术会带上）', 'ok');
      } catch (e) { toast(e.message, 'err'); }
    });

    $('#btn-check-update').addEventListener('click', () => checkUpdate(false));
    $('#btn-shortcut').addEventListener('click', async () => {
      if (!native) { toast('浏览器预览模式不支持', 'err'); return; }
      const r = await native.createShortcut();
      if (r && r.ok) toast('桌面快捷方式已就绪：' + (r.path || ''), 'ok');
      else toast('创建失败：' + ((r && (r.error || r.reason)) || ''), 'err');
    });
    $('#btn-open-data').addEventListener('click', () => { if (native && v.dataDir) native.openPath(v.dataDir); else toast(v.dataDir || ''); });
    $('#btn-reload').addEventListener('click', async () => { await refreshAll(); toast('已重新载入', 'ok'); renderPage(); });
  }

  // ---------------- 更新 ----------------

  function syncVersionUI() {
    const v = state.version || {};
    const sv = $('#side-version');
    if (sv) sv.textContent = 'v' + (v.version || '0.0.0');
  }

  function updateUpdateUI() {
    const chip = $('#top-update-chip');
    const info = state.updateInfo;
    if (chip) {
      if (info && info.ok && info.available) {
        chip.hidden = false;
        chip.textContent = `有新版本 v${info.latest} · 去更新`;
        chip.onclick = () => { go('settings'); };
      } else chip.hidden = true;
    }
    const box = $('#update-box');
    const hint = $('#update-hint');
    if (hint) {
      if (state.checking) hint.textContent = '检查中…';
      else if (info && info.ok && !info.available) hint.textContent = `已是最新版本（v${info.current}）`;
      else if (info && !info.ok) hint.textContent = '检查失败：' + (info.error || '');
      else hint.textContent = '';
      hint.className = 'test-result ' + (info && info.ok && !info.available ? 'ok' : (info && !info.ok ? 'err' : ''));
    }
    if (!box) return;
    if (!info) { box.innerHTML = '<span class="muted">点「检查更新」看看有没有新版本。</span>'; return; }
    if (!info.ok) { box.innerHTML = `<span class="muted">检查更新失败：${esc(info.error || '')}</span>`; return; }
    if (!info.available) { box.innerHTML = `<span class="muted">当前已是最新版本 v${esc(info.current)}。</span>`; return; }
    const p = state.updateProgress;
    let prog = '';
    if (state.updating && p) {
      if (p.phase === 'download') prog = `<div class="progress-head"><span class="ph">正在下载更新包 ${esc(p.percent ? p.percent.toFixed(0) : 0)}%</span><span class="muted">${(p.received / 1048576).toFixed(1)} / ${(p.total / 1048576).toFixed(1)} MB</span></div><div class="progress-track"><i style="width:${p.percent || 3}%"></i></div>`;
      else if (p.phase === 'extract') prog = '<div class="progress-head"><span class="ph">正在解压更新包…</span></div><div class="progress-track"><i style="width:70%"></i></div>';
      else if (p.phase === 'launch') prog = '<div class="progress-head"><span class="ph">正在替换程序并准备重启…</span></div><div class="progress-track"><i style="width:92%"></i></div>';
      else prog = '<div class="progress-head"><span class="ph">准备更新…</span></div><div class="progress-track"><i style="width:4%"></i></div>';
    }
    box.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <b>发现新版本 v${esc(info.latest)}</b>
        <span class="muted">（当前 v${esc(info.current)}，${info.kind === 'app' ? '快速更新包' : '完整包'}${info.asset ? ' · ' + (info.asset.size / 1048576).toFixed(1) + ' MB' : ''}）</span>
        <button class="btn small primary" id="btn-apply-update" ${state.updating ? 'disabled' : ''}>${state.updating ? '更新中…' : '立即更新'}</button>
      </div>
      ${prog}
      ${info.notes ? `<div class="notes">${esc(info.notes)}</div>` : ''}
      <div class="muted" style="margin-top:8px;font-size:11.5px">更新只替换程序文件，线索库与配置留在本机不动。</div>`;
    const btn = $('#btn-apply-update');
    if (btn) btn.addEventListener('click', applyUpdate);
  }

  async function checkUpdate(silent) {
    if (state.checking) return;
    if (!native) { if (!silent) toast('浏览器预览模式不支持应用内更新', 'err'); return; }
    state.checking = true;
    updateUpdateUI();
    try {
      const info = await native.checkUpdate();
      state.updateInfo = info;
      if (info && info.ok && info.available && !silent) toast(`发现新版本 v${info.latest}`, 'ok');
      if (!silent && info && info.ok && !info.available) toast(`已是最新版本 v${info.current}`, 'ok');
      if (!silent && info && !info.ok) toast('检查更新失败：' + (info.error || ''), 'err');
    } catch (e) {
      state.updateInfo = { ok: false, error: String((e && e.message) || e) };
      if (!silent) toast('检查更新失败', 'err');
    } finally {
      state.checking = false;
      updateUpdateUI();
    }
  }

  async function applyUpdate() {
    if (!native || state.updating) return;
    if (!window.confirm('更新会下载新版本、替换程序文件并自动重启应用，线索和配置不受影响。现在更新？')) return;
    state.updating = true;
    state.updateProgress = { phase: 'start' };
    if (native.onUpdateProgress) {
      native.onUpdateProgress((p) => { state.updateProgress = p; if (state.page === 'settings') updateUpdateUI(); });
    }
    updateUpdateUI();
    try {
      const r = await native.applyUpdate();
      if (!r.ok) {
        state.updating = false;
        state.updateProgress = null;
        toast(r.error || '更新失败', 'err');
        updateUpdateUI();
      } else {
        toast('更新完成，应用正在重启…', 'ok');
      }
    } catch (e) {
      state.updating = false;
      toast('更新失败：' + e.message, 'err');
      updateUpdateUI();
    }
  }

  // ---------------- 启动 ----------------

  async function boot() {
    // 版本信息
    try {
      if (native) state.version = await native.getVersion();
      else {
        const a = await api('/api/app');
        state.version = { version: a.version, packaged: false, repo: 'manchuyi0319/ai-leads-workbench', dataDir: a.data_dir };
      }
    } catch (e) { state.version = { version: '0.0.0', packaged: false }; }
    syncVersionUI();

    try {
      await refreshAll();
    } catch (e) {
      toast('加载本地数据失败：' + e.message, 'err');
    }
    await loadTask();
    go('dashboard');

    if (state.version && state.version.shortcutNotice) {
      toast('已创建桌面快捷方式：' + state.version.shortcutNotice, 'ok');
    }
    if (native && state.version && state.version.packaged) {
      setTimeout(() => checkUpdate(true), 1500);
    }
  }

  // 侧边栏与顶栏事件（只绑一次）
  function bindShell() {
    $('#nav').addEventListener('click', (e) => {
      const b = e.target.closest('.nav-item');
      if (b) go(b.dataset.page);
    });
    $('#top-refresh').addEventListener('click', async () => {
      try {
        await refreshAll();
        if (state.page === 'leads') { renderLeadRows(); }
        else if (state.page === 'dashboard') renderPage();
        toast('已刷新', 'ok');
      } catch (e) { toast(e.message, 'err'); }
    });
    $('#side-update-btn').addEventListener('click', () => checkUpdate(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
    if (native && native.onUpdateProgress) { /* 进度监听在 applyUpdate 时注册 */ }
  }

  bindShell();
  boot();
})();
