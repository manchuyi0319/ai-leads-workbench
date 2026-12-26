'use strict';
// src/store.js —— 线索库与采集记录（JSON 文件，纯本机）
const fs = require('fs');
const path = require('path');
const { dataDir } = require('./config');
const { uid, nowIso, normalizeCompany } = require('./util');

const STATUS = ['new', 'contacted', 'following', 'won', 'invalid'];

function storePath() {
  return path.join(dataDir(), 'leads.json');
}

function emptyState() {
  return { schema: 1, leads: [], runs: [] };
}

function load() {
  try {
    if (fs.existsSync(storePath())) {
      const raw = JSON.parse(fs.readFileSync(storePath(), 'utf8'));
      if (raw && Array.isArray(raw.leads)) {
        raw.runs = Array.isArray(raw.runs) ? raw.runs : [];
        return raw;
      }
    }
  } catch (e) {
    // 文件损坏：备份后重建，避免整个程序打不开
    try { fs.copyFileSync(storePath(), storePath() + '.broken-' + Date.now()); } catch (_) {}
  }
  return emptyState();
}

function save(state) {
  fs.mkdirSync(dataDir(), { recursive: true });
  const tmp = storePath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, storePath());
}

function listLeads() {
  const leads = load().leads.slice();
  leads.sort((a, b) => (b.priority || 0) - (a.priority || 0) || String(b.updated_at).localeCompare(String(a.updated_at)));
  return leads;
}

function getLead(id) {
  return load().leads.find((l) => l.id === id) || null;
}

function findDuplicate(state, cand) {
  const cn = normalizeCompany(cand.company);
  const sigUrl = cand.signal && cand.signal.url;
  for (const l of state.leads) {
    if (cn && normalizeCompany(l.company) === cn) return l;
    if (sigUrl && l.signals.some((s) => s.url && s.url === sigUrl)) return l;
  }
  return null;
}

/**
 * 写入一条候选线索（含一个信号）。同一企业 / 同一链接会合并，不重复建卡。
 * 返回 { lead, merged }
 */
function upsertLead(cand, runId) {
  const state = load();
  const existing = findDuplicate(state, cand);
  const sig = { ...cand.signal };
  if (existing) {
    const dupSig = existing.signals.some((s) => (sig.url && s.url === sig.url) || (sig.title && s.title === sig.title));
    if (!dupSig) existing.signals.push(sig);
    for (const k of ['region', 'industry', 'website', 'contact', 'demand']) {
      if ((!existing[k] || existing[k] === '') && cand[k]) existing[k] = cand[k];
    }
    if (!existing.company_verified && cand.company_verified) existing.company_verified = true;
    existing.signal_type = sig.type || existing.signal_type;
    existing.summary = cand.summary || existing.summary;
    existing.updated_at = nowIso();
    existing.last_run = runId || existing.last_run;
    if (cand.score) {
      existing.priority = cand.score.priority;
      existing.priority_label = cand.score.label;
      existing.reasons = cand.score.reasons;
    }
    save(state);
    return { lead: existing, merged: true };
  }

  const lead = {
    id: uid('ld'),
    company: cand.company,
    region: cand.region || '',
    industry: cand.industry || '',
    website: cand.website || '',
    contact: cand.contact || '',
    demand: cand.demand || '',
    company_verified: !!cand.company_verified,
    signal_type: sig.type || '其他',
    summary: cand.summary || '',
    signals: [sig],
    priority: cand.score ? cand.score.priority : 0,
    priority_label: cand.score ? cand.score.label : '低',
    reasons: cand.score ? cand.score.reasons : [],
    status: 'new',
    note: '',
    created_at: nowIso(),
    updated_at: nowIso(),
    first_run: runId || '',
    last_run: runId || '',
  };
  state.leads.push(lead);
  save(state);
  return { lead, merged: false };
}

function updateLead(id, patch) {
  const state = load();
  const lead = state.leads.find((l) => l.id === id);
  if (!lead) return null;
  if (patch && typeof patch.status === 'string' && STATUS.includes(patch.status)) lead.status = patch.status;
  if (patch && typeof patch.note === 'string') lead.note = patch.note.slice(0, 4000);
  lead.updated_at = nowIso();
  save(state);
  return lead;
}

function applyScore(id, score) {
  if (!score) return null;
  const state = load();
  const lead = state.leads.find((l) => l.id === id);
  if (!lead) return null;
  lead.priority = score.priority;
  lead.priority_label = score.label;
  lead.reasons = score.reasons;
  save(state);
  return lead;
}

function deleteLead(id) {
  const state = load();
  const before = state.leads.length;
  state.leads = state.leads.filter((l) => l.id !== id);
  if (state.leads.length === before) return false;
  save(state);
  return true;
}

function addRun(run) {
  const state = load();
  state.runs.unshift(run);
  state.runs = state.runs.slice(0, 30);
  save(state);
  return run;
}

function listRuns() {
  return load().runs;
}

function localDay(iso) {
  try {
    const d = new Date(iso);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  } catch (e) {
    return '';
  }
}

function stats() {
  const all = listLeads();
  const today = localDay(nowIso());
  const open = all.filter((l) => l.status !== 'invalid');
  const byStatus = {};
  for (const s of STATUS) byStatus[s] = 0;
  for (const l of all) byStatus[l.status] = (byStatus[l.status] || 0) + 1;
  const byType = { 招聘: 0, 招标: 0, 动态: 0, 其他: 0 };
  for (const l of all) byType[l.signal_type] = (byType[l.signal_type] || 0) + 1;
  return {
    total: all.length,
    today_new: all.filter((l) => localDay(l.created_at) === today).length,
    high_open: open.filter((l) => l.priority >= 85).length,
    followed: (byStatus.contacted || 0) + (byStatus.following || 0) + (byStatus.won || 0),
    won: byStatus.won || 0,
    by_status: byStatus,
    by_type: byType,
  };
}

module.exports = {
  STATUS,
  load,
  save,
  listLeads,
  getLead,
  upsertLead,
  applyScore,
  updateLead,
  deleteLead,
  addRun,
  listRuns,
  stats,
};
