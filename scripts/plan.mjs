#!/usr/bin/env node
/**
 * beijing-trip 兜底脚本（没有高德 MCP 时使用）
 * 距离、耗时与费用估算、日内排序、日历检查、景点详情、高德 URI 链接。无外部依赖，Node 18+。
 *
 * 用法：
 *   node plan.mjs list [--zone Z1] [--tag 儿童] [--closed Mon] [--kids] [--elderly] [--date YYYY-MM-DD] [--unverified]
 *   node plan.mjs info <A> [--date YYYY-MM-DD]
 *   node plan.mjs dist <A> <B>
 *   node plan.mjs eta <A> <B> [--mode auto|walk|bike|metro|taxi] [--at HH:MM]
 *   node plan.mjs matrix <A,B,C,...> [--mode metro] [--at HH:MM]
 *   node plan.mjs order --start <A> --pois <B,C,D> [--end <E>] [--from HH:MM]
 *                       [--mode auto|metro|taxi|walk] [--pace fast|normal|slow] [--date YYYY-MM-DD] [--elderly] [--kids]
 *                       [--keep-order 按给定顺序核对，不重排] [--stay 景点=分钟,...] [--must-end HH:MM 到达终点的最晚时间]
 *                       [--no-dinner 不自动排晚饭；默认看完最后一个点先吃晚饭（17:00 起，1 个半小时）再回终点；
 *                        下午结束得早就先回酒店一带，晚饭在酒店附近吃，不为凑饭点加景点]
 *   node plan.mjs days --from YYYY-MM-DD --to YYYY-MM-DD --pois <B,C,D,...> [--hotel <H>]
 *                      [--pace fast|normal|slow] [--elderly] [--kids] [--mode auto|metro|taxi]
 *                      [--arrive HH:MM@站点] [--depart HH:MM@站点] [--fixed 景点@YYYY-MM-DD,...] [--must <B,C>]
 *   node plan.mjs fare [--taxi-km <公里> [--at HH:MM]] [--metro-km <公里>]
 *   node plan.mjs near <A> [--n 8]
 *   node plan.mjs calendar <YYYY-MM-DD>[..YYYY-MM-DD]
 *   node plan.mjs link <A> [--from <B>] [--mode bus|car|walk|ride]
 *   node plan.mjs html <行程.md> [--out <行程.html>]   从行程 Markdown 生成行程卡 HTML（每天一张，上方地图，下方时间表）
 *
 * 地点 A、B 可以是 pois.json 的 id、名称片段，或“经度,纬度[,名称]”（GCJ-02）。
 * --date 决定星期几、节假日和淡旺季开放时间，排日程时务必传。
 * 景点有 gates 时，order 按出入口算路程：进门取离上一站最近的入口，出门取离下一站最近的出口（故宫只能午门进）。
 * 所有耗时都是估算：步行 12 分钟/公里，地铁 14 + 2.4×直线公里 分钟，打车按二环内 22 km/h、
 * 高峰 15 km/h、郊区 38 km/h 加 8 分钟叫车。远郊景点用固定的门到门时间。
 */
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const REF = join(here, '..', 'references');
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WD_ZH = ['日', '一', '二', '三', '四', '五', '六'];

function loadJson(name) {
  const p = join(REF, name);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}
const DATA = loadJson('pois.json');
if (!DATA) { console.error('找不到 references/pois.json'); process.exit(1); }
const POIS = DATA.pois || [];
const ANCHORS = DATA.anchors || [];
const ALL = new Map();
for (const p of POIS) ALL.set(p.id, { ...p, kind: 'poi' });
for (const a of ANCHORS) ALL.set(a.id, { ...a, kind: 'anchor' });
const HOLIDAYS = loadJson('holidays.json');

// ---------- 通用工具 ----------
function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const n = argv[i + 1];
      if (n !== undefined && !n.startsWith('--')) { args[k] = n; i++; } else args[k] = true;
    } else args._.push(a);
  }
  return args;
}
function parseDate(s) {
  if (!s || s === true) return null;
  const d = new Date(`${s}T00:00:00`);
  if (isNaN(d)) throw new Error(`日期格式应为 YYYY-MM-DD：${s}`);
  return d;
}
function fmtDate(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function mmdd(d) { return fmtDate(d).slice(5); }
function inRange(md, from, to) { return from <= to ? (md >= from && md <= to) : (md >= from || md <= to); }
function hmToMin(hm) { const [h, m] = String(hm).split(':').map(Number); return h * 60 + (m || 0); }
function minToHm(min) {
  min = Math.round(min);
  const h = Math.floor(min / 60), m = min % 60;
  return `${String(h % 24).padStart(2, '0')}:${String(m).padStart(2, '0')}${h >= 24 ? '(+1)' : ''}`;
}

function toPoint(p) {
  return { id: p.id, name: p.name, lng: p.lng, lat: p.lat, kind: p.kind, poi: p.kind === 'poi' ? p : null, gate: null };
}
function resolvePoint(token) {
  token = String(token).trim();
  if (ALL.has(token)) return toPoint(ALL.get(token));
  const m = token.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(.+))?$/);
  if (m) return { id: token, name: m[3] || token, lng: +m[1], lat: +m[2], kind: 'raw', poi: null, gate: null };
  const hits = [...ALL.values()].filter(p => p.name.includes(token));
  if (hits.length === 1) return toPoint(hits[0]);
  if (hits.length > 1) throw new Error(`“${token}” 匹配到多个：${hits.map(h => h.id).join(', ')}，请用 id`);
  throw new Error(`未知地点：${token}。用 list 查看 id，或用 经度,纬度`);
}

function haversineKm(a, b) {
  const R = 6371, toRad = d => d * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
function isPeak(min) { return (min >= 7 * 60 && min < 9 * 60 + 30) || (min >= 16 * 60 + 30 && min < 19 * 60 + 30); }
function inSecondRing(pt) { return pt.lng > 116.34 && pt.lng < 116.45 && pt.lat > 39.87 && pt.lat < 39.96; }
function inCity(pt) { return pt.lng > 116.15 && pt.lng < 116.72 && pt.lat > 39.80 && pt.lat < 40.12; }

// ---------- 日历、季节、闭馆 ----------
function holidayInfo(date) {
  const y = HOLIDAYS && HOLIDAYS.years && HOLIDAYS.years[String(date.getFullYear())];
  if (!y) return { known: false, name: null, workday: false };
  const ds = fmtDate(date);
  const h = y.holidays.find(h => ds >= h.from && ds <= h.to);
  return { known: true, name: h ? h.name : null, workday: y.workdays.includes(ds) };
}

/** 按日期取开放时间；没有日期或没有 seasons 时用默认值 */
function hoursFor(poi, date) {
  if (!poi) return null;
  const base = { open: poi.open, close: poi.close, last_entry: poi.last_entry, core: null, season: null };
  if (!date || !Array.isArray(poi.seasons)) return base;
  const s = poi.seasons.find(s => inRange(mmdd(date), s.from, s.to));
  if (!s) return base;
  return {
    open: s.open ?? base.open, close: s.close ?? base.close, last_entry: s.last_entry ?? base.last_entry,
    core: s.core || null, season: `${s.from}–${s.to}`,
  };
}

/** 判断当天是否闭馆；法定节假日把周闭馆日视为开放（以公告为准） */
function closedState(poi, date) {
  const res = { closed: false, notes: [], partial: null, partialEssential: false };
  if (!poi || !date) return res;
  const wdIdx = date.getDay(), wd = WD[wdIdx];
  const hol = holidayInfo(date);
  if ((poi.closed || []).includes(wd)) {
    if (hol.name) res.notes.push(`${hol.name}假期，周${WD_ZH[wdIdx]}通常照常开放（以公告为准）`);
    else { res.closed = true; res.notes.push(`周${WD_ZH[wdIdx]}闭馆`); }
  } else if (hol.workday && (wd === 'Sat' || wd === 'Sun') && (poi.closed || []).includes('Fri')) {
    res.notes.push('调休上班日，可能按工作日规则不开放');
  }
  const pc = poi.partial_closed;
  if (pc && pc.days.includes(wd) && !hol.name) {
    res.partial = pc.what;
    res.partialEssential = !!pc.essential;
    res.notes.push(`周${WD_ZH[wdIdx]}${pc.what}不开放${pc.except ? `（${pc.except}）` : ''}`);
  }
  return res;
}

// ---------- 出入口 ----------
function gatePoints(pt, role) {
  const g = pt.poi && pt.poi.gates;
  if (!g || !g.length) return [{ ...pt, gate: null }];
  let ok = g.filter(x => x.role === 'both' || x.role === role);
  if (!ok.length) ok = g;
  return ok.map(x => ({ ...pt, lng: x.lng, lat: x.lat, gate: x.name }));
}
function nearest(from, cands) {
  let best = cands[0], bd = Infinity;
  for (const c of cands) { const d = haversineKm(from, c); if (d < bd) { bd = d; best = c; } }
  return best;
}

// ---------- 路程估算 ----------
// 远郊景点：门到门固定值（从市中心出发）
const LONG_HAUL = {
  badaling: { minutes: 150, costCny: 60, note: '京张高铁清河/北京北→八达岭长城站+摆渡，门到门约 2.5 小时；打车约 1.5 小时 250–300 元' },
  mutianyu: { minutes: 120, costCny: 300, note: '打车或包车 1.5–2 小时，单程 250–350 元；公共交通 2.5 小时以上' },
  juyongguan: { minutes: 75, costCny: 150, note: '打车约 1 小时' },
  ming_tombs: { minutes: 90, costCny: 40, note: '昌平线+摆渡或打车 1 小时' },
  gubei_water_town: { minutes: 150, costCny: 100, note: '东直门直通车约 2 小时，或高铁到密云再接驳，约 2.5 小时' },
  jinshanling: { minutes: 150, costCny: 400, note: '包车约 2.5 小时' },
  hongluosi: { minutes: 100, costCny: 250, note: '与慕田峪同方向，打车' },
  universal: { minutes: 60, costCny: 6, note: '7 号线/八通线到环球度假区站约 1 小时' },
  grand_canal: { minutes: 60, costCny: 6, note: '6 号线北运河西站约 1 小时' },
  tanzhesi: { minutes: 90, costCny: 120, note: '打车 1.5 小时或苹果园转 931 路' },
  wildlife_park: { minutes: 75, costCny: 150, note: '打车 1 小时以上' },
  shougang_park: { minutes: 60, costCny: 6, note: '6 号线金安桥站约 1 小时' },
  lugouqiao: { minutes: 60, costCny: 6, note: '16 号线宛平城站约 1 小时' },
  xiangshan: { minutes: 70, costCny: 7, note: '10 号线巴沟换西郊线约 70 分钟；红叶季周末只能西郊线' },
  botanical_garden: { minutes: 65, costCny: 7, note: '西郊线植物园站约 65 分钟' },
  badachu: { minutes: 70, costCny: 60, note: '苹果园或金安桥打车' },
};

/**
 * 北京出租车计价（2026-11-17 核验）：起步 13 元含 3 公里，之后 2.3 元/公里；单程超过 15 公里的部分加收 50%；
 * 23:00 至次日 5:00 每公里单价加 20%；燃油附加费 1 元/次。低速等候费不计，高峰另估。
 */
function taxiFare(km, atMin = null) {
  const night = atMin != null && (atMin >= 23 * 60 || atMin < 5 * 60);
  const unit = 2.3 * (night ? 1.2 : 1);
  let fare = 13 + Math.max(0, Math.min(km, 15) - 3) * unit + Math.max(0, km - 15) * unit * 1.5 + 1;
  return Math.round(fare);
}
/** 北京地铁计程票价（2026-11-17 核验）：6 公里内 3 元，12 内 4 元，22 内 5 元，32 内 6 元，之后每 20 公里加 1 元；不含两条机场线 */
function metroFare(km) {
  return km <= 6 ? 3 : km <= 12 ? 4 : km <= 22 ? 5 : km <= 32 ? 6 : 6 + Math.ceil((km - 32) / 20);
}

function estimate(a, b, mode = 'auto', at = null) {
  const d = haversineKm(a, b);
  const peak = at != null && isPeak(at);
  const base = { distKm: +d.toFixed(1), peak };
  if (a.id === b.id) return { ...base, mode: 'walk', minutes: Math.max(2, Math.round(d * 12 * 1.2)), costCny: 0, note: '园内步行' };
  const lhA = LONG_HAUL[a.id], lhB = LONG_HAUL[b.id];
  if ((lhA || lhB) && !(lhA && lhB) && (inCity(a) || inCity(b)) && d > 3) {
    const lh = lhA || lhB;
    return { ...base, mode: 'longhaul', minutes: lh.minutes, costCny: lh.costCny, note: lh.note };
  }
  const suburban = !inCity(a) || !inCity(b) || !!lhA || !!lhB;
  if (mode === 'auto') mode = d < 1.2 ? 'walk' : (suburban ? 'taxi' : 'metro');
  if (mode === 'metro' && suburban) mode = 'taxi';
  if (mode === 'walk') return { ...base, mode, minutes: Math.max(3, Math.round(d * 12 * 1.2)), costCny: 0, note: '步行' };
  if (mode === 'bike') {
    const min = Math.round(3 + d * 1.25 * 5);
    return { ...base, mode, minutes: min, costCny: 1.5 * Math.ceil(min / 15), note: '共享单车' };
  }
  if (mode === 'taxi') {
    const road = d * 1.35;
    const v = suburban ? 38 : peak ? 15 : (inSecondRing(a) && inSecondRing(b) ? 22 : 28);
    const minutes = Math.round(8 + road / v * 60);
    let cost = taxiFare(road, at);
    if (peak) cost = Math.round(cost * 1.25); // 高峰低速等候粗估
    return { ...base, mode, minutes, costCny: cost, note: peak ? '打车（高峰）' : '打车' };
  }
  let minutes = d > 20 ? 20 + d * 2.0 : 14 + d * 2.4;
  if (peak) minutes += 5;
  return { ...base, mode: 'metro', minutes: Math.round(minutes), costCny: metroFare(d * 1.2), note: '地铁（含进出站与换乘均摊）' };
}

const MODE_ZH = { walk: '步行', bike: '骑行', metro: '地铁', taxi: '打车', longhaul: '远郊' };
function legText(leg) {
  const cost = leg.costCny ? `，约 ${leg.costCny} 元` : '';
  return `${MODE_ZH[leg.mode] || leg.mode} ${leg.distKm} 公里 ${leg.minutes} 分钟${cost}${leg.peak ? '（高峰）' : ''}`;
}
function visitMinutes(poi, pace) {
  if (!poi || !poi.dur) return 60;
  const [a, b] = poi.dur;
  return pace === 'fast' ? a : pace === 'slow' ? b : Math.round((a + b) / 2);
}
const BUFFER = { fast: 5, normal: 10, slow: 15 };

// ---------- 日内模拟 ----------
// 晚饭：每天的表里都要有，1 个半小时，17:00 起；17:30 后才到下一个点就先吃再进；最后一个点看完先吃晚饭再回酒店。
// 不为凑饭点往行程里加景点。
const DINNER_FROM = 17 * 60, DINNER_TRIGGER = 17 * 60 + 30, DINNER_LEN = 90;
function simulate(seq, start, end, fromMin, mode, pace, date, opts = {}) {
  let t = fromMin, travel = 0, waiting = 0, viol = 0, walkKm = 0, cost = 0, lunch = false, cut = 0;
  // opts.dinner === false：不自动排晚饭（离开日由模型按车次自己安排）；17:00 后才出门的晚间行程也不排
  let dinner = opts.dinner === false || fromMin >= DINNER_FROM, lastName = '';
  let cur = start.poi && start.poi.gates ? nearest(seq[0], gatePoints(start, 'out')) : start;
  const rows = [], seasonal = [];
  for (let i = 0; i < seq.length; i++) {
    const p = seq[i];
    const entry = nearest(cur, gatePoints(p, 'in'));
    const nextTarget = i + 1 < seq.length ? seq[i + 1] : end;
    const outs = gatePoints(p, 'out');
    const exit = nextTarget ? nearest(nextTarget, outs) : (outs.find(o => o.gate === entry.gate) || outs[0]);

    const leg = estimate(cur, entry, mode, t);
    travel += leg.minutes; cost += leg.costCny || 0;
    if (leg.mode === 'walk') walkKm += leg.distKm;
    let arrive = t + leg.minutes;
    if (!lunch && arrive >= 11 * 60 + 30 && fromMin < 11 * 60 + 30) {
      rows.push({ from: minToHm(arrive), to: minToHm(arrive + 60), name: '午餐时间（自理）', leg: '', notes: '' });
      arrive += 60; lunch = true;
    }
    if (!dinner && arrive >= DINNER_TRIGGER) {
      rows.push({ from: minToHm(arrive), to: minToHm(arrive + DINNER_LEN), name: '晚餐时间（自理）', leg: '', notes: `在${p.name}附近吃` });
      arrive += DINNER_LEN; dinner = true;
    }
    const poi = p.poi;
    const h = hoursFor(poi, date);
    const notes = [];
    let wait = 0;
    if (h && h.open) {
      const o = hmToMin(h.open);
      if (arrive < o) { wait = o - arrive; notes.push(`等开门到 ${h.open}`); }
    }
    waiting += wait;
    const startAt = arrive + wait;
    let visit = visitMinutes(poi, pace);
    if (h && h.last_entry && startAt > hmToMin(h.last_entry)) { viol++; notes.push(`已过停止入场 ${h.last_entry}`); }
    else if (h && h.close) {
      // 关门前剩余时间不够：不足最短停留的 60% 算冲突，否则按关门时间缩短
      const avail = hmToMin(h.close) - startAt;
      const minDur = poi && poi.dur ? poi.dur[0] : 30;
      if (avail < visit) {
        if (avail < minDur * 0.6) { viol++; notes.push(`${h.close} 关门，只剩 ${Math.max(0, avail)} 分钟，不够看`); }
        else notes.push(`${h.close} 关门，游览缩短到 ${avail} 分钟`);
        cut += visit - Math.max(0, avail);
        visit = Math.max(0, avail);
      }
    }
    if (h && h.core) {
      const c = h.core;
      if (startAt > hmToMin(c.last_entry)) { if (c.essential) viol++; notes.push(`${c.what} ${c.last_entry} 已停止进入`); }
      else if (startAt + visit > hmToMin(c.close)) notes.push(`${c.what} ${c.close} 关门，先看`);
      if (startAt < hmToMin(c.open)) notes.push(`${c.what} ${c.open} 才开`);
    }
    // 跨过饭点的长游览：在园内或出口附近吃，加 30 分钟
    if (!lunch && startAt < 11 * 60 + 30 && startAt + visit > 13 * 60 && visit >= 150) {
      visit += 30; lunch = true; notes.push('跨饭点，园内或出口附近吃午饭（已加 30 分钟）');
    }
    if (!dinner && startAt < DINNER_TRIGGER && startAt + visit > 19 * 60 && visit >= 150) {
      visit += DINNER_LEN; dinner = true; notes.push(`跨晚饭点，园内或出口附近吃晚饭（已加 ${DINNER_LEN} 分钟）`);
    }
    if (h && h.season) seasonal.push(`${p.name}（${h.season}：${h.open || '?'}–${h.close || '?'}${h.last_entry ? `，${h.last_entry} 停止入场` : ''}）`);
    const cs = closedState(poi, date);
    if (cs.closed || cs.partialEssential) viol++;
    notes.push(...cs.notes);
    if (poi && poi.booking === 'must') notes.push('🎫 需预约');
    if (poi && poi.booking === 'peak') notes.push('🎫 节假日需预约');
    if (poi && poi.tags && poi.tags.includes('大体力')) notes.push('大体力');
    walkKm += (poi && poi.walk_km) || 0;
    let gateTxt = '';
    if (entry.gate || exit.gate) gateTxt = entry.gate === exit.gate ? `（${entry.gate}进出）` : `（${entry.gate || '?'}进，${exit.gate || '?'}出）`;
    rows.push({ from: minToHm(startAt), to: minToHm(startAt + visit), name: p.name + gateTxt, leg: legText(leg), notes: notes.join('；') });
    t = startAt + visit + BUFFER[pace];
    cur = exit;
    lastName = p.name + (exit.gate && p.poi && p.poi.gates && p.poi.gates.length > 1 ? exit.gate : '');
  }
  if (end) {
    const endType = ALL.get(end.id) && ALL.get(end.id).type;
    const toStation = endType === 'station' || endType === 'airport';
    const gap = Math.max(0, DINNER_FROM - t);
    const leg = estimate(cur, end, mode, t);
    travel += leg.minutes; cost += leg.costCny || 0;
    if (!dinner && seq.length && !toStation && gap > 90) {
      // 下午结束得早：先回酒店那一带，晚饭在酒店附近吃，吃完回酒店。不为凑饭点加景点。
      rows.push({ from: minToHm(t), to: minToHm(t + leg.minutes), name: `→ ${end.name}`, leg: legText(leg), notes: '' });
      t += leg.minutes;
      const wait = Math.max(0, DINNER_FROM - t);  // 不到 20 分钟的空档直接开吃
      if (wait > 20) rows.push({ from: minToHm(t), to: minToHm(t + wait), name: '自由活动（歇脚或附近逛逛）', leg: '', notes: '离酒店近，也可以先回房间歇脚' });
      const d0 = wait > 20 ? t + wait : t;
      rows.push({ from: minToHm(d0), to: minToHm(d0 + DINNER_LEN), name: '晚餐时间（自理）', leg: '', notes: `在${end.name}附近吃，吃完回酒店` });
      t = d0 + DINNER_LEN; dinner = true;
    } else {
      // 先吃晚饭再回：离 17:00 不到 20 分钟就直接吃，差 20–90 分钟先在附近自由活动。终点是车站机场时只在已到饭点时排。
      if (!dinner && seq.length && (gap <= 20 || !toStation)) {
        if (gap > 20) rows.push({ from: minToHm(t), to: minToHm(t + gap), name: '自由活动（附近逛逛或歇脚）', leg: '', notes: `离晚饭还有 ${gap} 分钟` });
        const ds = gap > 20 ? t + gap : t;
        rows.push({ from: minToHm(ds), to: minToHm(ds + DINNER_LEN), name: '晚餐时间（自理）', leg: '', notes: `在${lastName}附近吃，吃完再走` });
        t = ds + DINNER_LEN; dinner = true;
      }
      const back = estimate(cur, end, mode, t); // 晚饭后出发，按当时是否高峰重算
      travel += back.minutes - leg.minutes; cost += (back.costCny || 0) - (leg.costCny || 0);
      rows.push({ from: minToHm(t), to: minToHm(t + back.minutes), name: `→ ${end.name}`, leg: legText(back), notes: '' });
      t += back.minutes;
    }
  }
  return { rows, travel, waiting, viol, cut, endMin: t, walkKm: +walkKm.toFixed(1), cost: Math.round(cost), seasonal };
}

function permutations(arr) {
  if (arr.length <= 1) return [arr];
  const out = [];
  arr.forEach((x, i) => {
    const rest = arr.slice(0, i).concat(arr.slice(i + 1));
    for (const p of permutations(rest)) out.push([x, ...p]);
  });
  return out;
}
function greedy(pois, start, fromMin, mode) {
  const left = [...pois], seq = [];
  let cur = start, t = fromMin;
  while (left.length) {
    left.sort((a, b) => estimate(cur, a, mode, t).minutes - estimate(cur, b, mode, t).minutes);
    const n = left.shift();
    seq.push(n);
    t += estimate(cur, n, mode, t).minutes + visitMinutes(n.poi, 'normal');
    cur = n;
  }
  return seq;
}

/** 单日最优顺序：点数不超过 cap 时全排列，否则贪心后两两交换改进；fixed 为 true 时只按给定顺序核对，不重排 */
function bestOrder(pois, start, end, fromMin, mode, pace, date, cap = 7, fixed = false, opts = {}) {
  // with 关系：依赖方（如人民大会堂）要紧跟在被依赖方（天安门广场）之后
  const withPenalty = seq => {
    let pen = 0;
    seq.forEach((p, i) => {
      for (const dep of (p.poi && p.poi.with) || []) {
        const j = seq.findIndex(q => q.id === dep);
        if (j < 0) continue;
        if (j !== i - 1 && j !== i + 1) pen += 1000; // 不相邻就得二次过广场安检、重新预约
        else if (j > i) pen += 100;
      }
    });
    return pen;
  };
  const evalSeq = seq => {
    const r = simulate(seq, start, end, fromMin, mode, pace, date, opts);
    return { ...r, seq, score: r.viol * 1000 + r.travel + r.waiting * 0.5 + r.cut * 3 + withPenalty(seq), withPen: withPenalty(seq) };
  };
  if (fixed) return evalSeq(pois);
  if (pois.length <= cap) {
    let best = null;
    for (const seq of permutations(pois)) { const r = evalSeq(seq); if (!best || r.score < best.score) best = r; }
    return best;
  }
  let best = evalSeq(greedy(pois, start, fromMin, mode));
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < best.seq.length; i++) for (let j = i + 1; j < best.seq.length; j++) {
      const s = [...best.seq]; [s[i], s[j]] = [s[j], s[i]];
      const r = evalSeq(s);
      if (r.score < best.score - 0.5) { best = r; improved = true; }
    }
  }
  return best;
}

// ---------- 节奏上限 ----------
const PACE = {
  fast: { start: '07:30', end: '21:30', max: 7, walk: 20, label: '特种兵' },
  normal: { start: '08:30', end: '20:00', max: 4, walk: 15, label: '正常' },
  // 慢游只是每天景点少，不限回酒店时间；end 只作分天计算的上限，与特种兵相同
  slow: { start: '09:00', end: '21:30', max: 3, walk: 10, label: '慢游' },
};
/** 有老人或 6 岁以下儿童：主景点减 1 且不超过 3，步行 8 公里，晚 1 小时出门，20:00 前回 */
function paceLimits(pace, care) {
  const p = { ...PACE[pace] };
  if (care) {
    p.max = Math.min(p.max - 1, 3);
    p.walk = 8;
    p.start = minToHm(hmToMin(p.start) + 60);
    p.end = minToHm(Math.min(hmToMin(p.end), 20 * 60));
  }
  return p;
}
function isMain(poi) { return !!(poi && poi.dur && poi.dur[1] >= 60); }
function isFullDay(poi) { return !!(poi && ((poi.tags || []).includes('整天') || (poi.dur && poi.dur[0] >= 360))); }
function stationBuffer(pt) {
  const a = ALL.get(pt.id);
  if (a && a.type === 'airport') return 120;
  if (['beijing_station', 'beijing_north', 'qinghe_station'].includes(pt.id)) return 45;
  return 60;
}
function parseAt(s, flag) {
  const m = String(s).match(/^(\d{1,2}:\d{2})@(.+)$/);
  if (!m) throw new Error(`${flag} 格式应为 HH:MM@站点，例如 11:30@beijing_west`);
  return { min: hmToMin(m[1]), pt: resolvePoint(m[2]) };
}

// ---------- 命令 ----------
const BOOK_ZH ={ must: '需预约', peak: '节假日预约', ticket: '购票', none: '免费' };
function verifyMark(p) { return p.verified ? (p.verify ? `${p.verified}⚠` : p.verified) : '未核'; }

function cmdList(args) {
  let list = POIS;
  const date = parseDate(args.date);
  if (args.zone) list = list.filter(p => p.zone === args.zone);
  if (args.tag) list = list.filter(p => (p.tags || []).includes(args.tag));
  if (args.closed) list = list.filter(p => (p.closed || []).includes(args.closed));
  if (args.kids) list = list.filter(p => (p.kids || 0) >= 4);
  if (args.elderly) list = list.filter(p => (p.elderly || 0) >= 4);
  if (args.unverified) list = list.filter(p => !p.verified || p.verify);
  const hoursHdr = date ? `${fmtDate(date)} 开放` : '默认开放';
  console.log(`| id | 名称 | 片区 | 停留(分) | ${hoursHdr} | 闭馆 | 预约 | 老人/儿童 | 核验 |`);
  console.log('|---|---|---|---|---|---|---|---|---|');
  for (const p of list) {
    const h = hoursFor(p, date);
    let hrs = h.open || h.close ? `${h.open || '全天'}–${h.close || ''}${h.last_entry ? `（${h.last_entry} 止）` : ''}` : '全天';
    if (date) { const cs = closedState(p, date); if (cs.closed) hrs = '当天闭馆'; else if (cs.partial) hrs += `；${cs.partial}不开`; }
    console.log(`| ${p.id} | ${p.name} | ${p.zone} | ${p.dur ? p.dur.join('–') : ''} | ${hrs} | ${(p.closed || []).join(',')} | ${BOOK_ZH[p.booking] || ''} | ${p.elderly}/${p.kids} | ${verifyMark(p)} |`);
  }
  console.log(`\n共 ${list.length} 处。核验列：日期为最近联网核验，⚠ 表示仍有未确认内容，“未核”表示只有模型知识。`);
  if (!args.zone && !args.tag && !args.closed && !args.unverified) {
    console.log('\n锚点（车站、酒店片区）：');
    for (const a of ANCHORS) console.log(`- ${a.id}：${a.name}`);
  }
}

function cmdInfo(args) {
  const pt = resolvePoint(args._[1]);
  const p = pt.poi;
  if (!p) { console.log(`${pt.name}：锚点，坐标 ${pt.lng},${pt.lat}`); return; }
  const date = parseDate(args.date);
  const h = hoursFor(p, date);
  console.log(`## ${p.name}（${p.id}，${p.zone} ${DATA.zones[p.zone] || ''}）`);
  console.log(`- 开放${date ? `（${fmtDate(date)}${h.season ? `，按 ${h.season}` : ''}）` : '（默认）'}：${h.open || '全天'}–${h.close || ''}${h.last_entry ? `，${h.last_entry} 停止入场` : ''}`);
  if (h.core) console.log(`- 核心景点：${h.core.what} ${h.core.open}–${h.core.close}，${h.core.last_entry} 停止进入`);
  if (p.seasons) console.log(`- 分季节：${p.seasons.map(s => `${s.from}–${s.to} ${s.open}–${s.close}${s.last_entry ? `（${s.last_entry} 止）` : ''}`).join('；')}`);
  if (p.hours_note) console.log(`- 时间说明：${p.hours_note}`);
  if (date) { const cs = closedState(p, date); if (cs.notes.length) console.log(`- 当天：${cs.notes.join('；')}`); }
  console.log(`- 闭馆日：${(p.closed || []).join(',') || '无'}${p.closed_note ? `；${p.closed_note}` : ''}`);
  if (p.partial_closed) console.log(`- 部分闭馆：${p.partial_closed.days.join(',')} ${p.partial_closed.what}（${p.partial_closed.except || ''}）`);
  console.log(`- 预约：${BOOK_ZH[p.booking] || p.booking}${p.booking_note ? `；${p.booking_note}` : ''}`);
  if (p.ticket) console.log(`- 票价：${p.ticket}`);
  if (p.gates) console.log(`- 出入口：${p.gates.map(g => `${g.name}（${g.role === 'in' ? '只进' : g.role === 'out' ? '只出' : '进出'}）`).join('、')}`);
  else if (p.gate) console.log(`- 出入口：${p.gate}`);
  if (p.metro) console.log(`- 地铁：${p.metro}`);
  if (p.taxi) console.log(`- 打车：${p.taxi}`);
  console.log(`- 停留 ${p.dur ? p.dur.join('–') : '?'} 分钟，园内步行约 ${p.walk_km ?? '?'} 公里，老人 ${p.elderly}/5，儿童 ${p.kids}/5`);
  if (p.tips) console.log(`- 提示：${p.tips}`);
  console.log(`- 核验：${p.verified ? `${p.verified} 联网核验` : '未联网核验，只有模型知识'}${p.verify ? `；仍待确认：${p.verify}` : ''}`);
  if (p.sources) console.log(`- 来源：${p.sources.join(' ')}`);
}

function cmdDist(args) {
  const a = resolvePoint(args._[1]), b = resolvePoint(args._[2]);
  console.log(`${a.name} → ${b.name}：直线 ${haversineKm(a, b).toFixed(2)} 公里`);
}

function cmdEta(args) {
  const a = resolvePoint(args._[1]), b = resolvePoint(args._[2]);
  const at = args.at ? hmToMin(args.at) : null;
  const modes = args.mode ? [args.mode] : ['walk', 'metro', 'taxi'];
  console.log(`${a.name} → ${b.name}${args.at ? `（${args.at} 出发）` : ''}：`);
  for (const m of modes) {
    const leg = estimate(a, b, m, at);
    console.log(`- ${legText(leg)}　${leg.note || ''}`);
    if (leg.mode === 'longhaul') break;
  }
  console.log('（估算值，按景点中心点计算，高峰另加 50%）');
}

function cmdMatrix(args) {
  const pts = String(args._[1] || '').split(',').filter(Boolean).map(resolvePoint);
  if (pts.length < 2) throw new Error('matrix 至少需要两个地点，用逗号分隔');
  const mode = args.mode || 'auto';
  const at = args.at ? hmToMin(args.at) : null;
  console.log(`| 分钟（${mode}） | ${pts.map(p => p.name).join(' | ')} |`);
  console.log(`|---|${pts.map(() => '---').join('|')}|`);
  for (const a of pts) {
    const cells = pts.map(b => {
      if (a.id === b.id) return '—';
      const from = nearest(b, gatePoints(a, 'out')), to = nearest(from, gatePoints(b, 'in'));
      return `${estimate(from, to, mode, at).minutes}`;
    });
    console.log(`| ${a.name} | ${cells.join(' | ')} |`);
  }
  console.log('（估算值，行为出发地、列为目的地，已按出入口计算）');
}

function cmdOrder(args) {
  const start = resolvePoint(args.start || 'hotel_qianmen');
  const pois = String(args.pois || '').split(',').filter(Boolean).map(resolvePoint);
  if (!pois.length) throw new Error('--pois 不能为空');
  const end = args.end ? resolvePoint(args.end) : null;
  const fromMin = hmToMin(args.from || '08:30');
  const mode = args.mode || 'auto';
  const pace = ['fast', 'normal', 'slow'].includes(args.pace) ? args.pace : 'normal';
  const date = parseDate(args.date);
  const lim = paceLimits(pace, !!(args.elderly || args.kids));
  // --stay 景点=分钟：覆盖停留时长，比如景山等日落待 90 分钟
  const stay = {};
  for (const tok of String(args.stay || '').split(',').filter(Boolean)) {
    const [k, v] = tok.split('=');
    const m = Math.round(+v);
    if (!(m > 0)) throw new Error(`--stay 格式应为 景点=分钟：${tok}`);
    const pt = resolvePoint(k);
    if (!pois.some(p => p.id === pt.id)) throw new Error(`--stay 里的 ${pt.name} 不在 --pois 中`);
    stay[pt.id] = m;
  }
  const seq = pois.map(p => (stay[p.id] && p.poi) ? { ...p, poi: { ...p.poi, dur: [stay[p.id], stay[p.id]] } } : p);
  const keep = !!args['keep-order'];
  const opts = { dinner: !args['no-dinner'] };
  const best = bestOrder(seq, start, end, fromMin, mode, pace, date, 7, keep, opts);
  let dateStr = '未指定日期，按默认开放时间';
  if (date) {
    const hol = holidayInfo(date);
    dateStr = `${fmtDate(date)} 周${WD_ZH[date.getDay()]}${hol.name ? `，${hol.name}假期` : ''}${hol.workday ? '，调休上班日' : ''}${hol.known ? '' : '，节假日数据缺该年份'}`;
  }
  console.log(`## ${keep ? '按指定顺序核对' : '日内排序'}（${dateStr}；节奏 ${pace}，交通 ${mode}，从 ${start.name} ${minToHm(fromMin)} 出发）\n`);
  console.log('| 时间 | 安排 | 交通（估算） | 提示 |');
  console.log('|---|---|---|---|');
  for (const r of best.rows) console.log(`| ${r.from}–${r.to} | ${r.name} | ${r.leg} | ${r.notes} |`);
  console.log(`\n结束约 ${minToHm(best.endMin)}；路上合计 ${best.travel} 分钟，等待 ${best.waiting} 分钟；步行约 ${best.walkKm} 公里；交通费约 ${best.cost} 元（地铁按每人，打车按整车）。`);
  if (best.seasonal.length) console.log(`开放时间按日期取季节：${best.seasonal.join('；')}。`);
  if (best.viol) console.log(`⚠ 有 ${best.viol} 处冲突（闭馆、过了停止入场或核心景点已关），需要减点或换天。`);
  if (best.walkKm > lim.walk) console.log(`⚠ 步行约 ${best.walkKm} 公里，超过${lim.label}${args.elderly || args.kids ? '（有老人或儿童）' : ''}上限 ${lim.walk} 公里，建议减点。`);
  if (best.withPen >= 1000) console.log('⚠ 必须同天的景点没有紧挨着（如人民大会堂要紧接天安门广场），中间隔开就得二次安检、重新预约。');
  if (end && args['must-end']) {
    const mustEnd = hmToMin(args['must-end']);
    if (best.endMin > mustEnd) console.log(`⚠ 约 ${minToHm(best.endMin)} 到达${end.name}，晚于要求的 ${args['must-end']}。`);
  }
  if (!date) console.log('⚠ 没传 --date：不检查闭馆，开放时间按默认（多为旺季）。');
  if (keep) {
    const auto = bestOrder(seq, start, end, fromMin, mode, pace, date, 7, false, opts);
    if (auto.score < best.score - 30) {
      const fmt = r => `路上 ${r.travel} 分钟、冲突 ${r.viol} 处、游览被压缩 ${r.cut} 分钟`;
      console.log(`提示：脚本自动排的顺序更省事（${fmt(auto)}；你的顺序：${fmt(best)}），自动顺序是 ${auto.seq.map(p => p.name).join(' → ')}。如果你的顺序是为日落、夜景等时段考虑，可以保留。`);
    }
  } else if (pois.length > 7) console.log('（点数超过 7 个，用的是贪心加两两交换，不是全排列）');
  if (Object.keys(stay).length) console.log(`停留时长按指定：${Object.entries(stay).map(([k, v]) => `${ALL.get(k).name} ${v} 分钟`).join('、')}。`);
  console.log('所有耗时为估算，早晚高峰另加 50%。');
}

/** 多天分配：给日期范围和景点清单，按闭馆、片区、体力上限分到各天，每天再排顺序 */
function cmdDays(args) {
  const from = parseDate(args.from);
  if (!from) throw new Error('需要 --from YYYY-MM-DD');
  const to = parseDate(args.to) || from;
  if (to < from) throw new Error('--to 早于 --from');
  const pace = ['fast', 'normal', 'slow'].includes(args.pace) ? args.pace : 'normal';
  const care = !!(args.elderly || args.kids);
  const lim = paceLimits(pace, care);
  const mode = args.mode || 'auto';
  const hotel = resolvePoint(args.hotel || 'hotel_qianmen');

  const ids = new Set(), pois = [];
  const addPoi = tok => {
    const pt = resolvePoint(tok);
    if (!pt.poi) throw new Error(`${pt.name} 不是景点，不能放进 --pois`);
    if (!ids.has(pt.id)) { ids.add(pt.id); pois.push(pt); }
    return pt;
  };
  for (const tok of String(args.pois || '').split(',').filter(Boolean)) addPoi(tok);
  const fixed = new Map();
  for (const tok of String(args.fixed || '').split(',').filter(Boolean)) {
    const [id, ds] = tok.split('@');
    if (!ds || !parseDate(ds)) throw new Error(`--fixed 格式应为 景点@YYYY-MM-DD：${tok}`);
    fixed.set(addPoi(id).id, fmtDate(parseDate(ds)));
  }
  const must = new Set();
  for (const tok of String(args.must || '').split(',').filter(Boolean)) must.add(addPoi(tok).id);
  if (!pois.length) throw new Error('--pois 不能为空');
  // 排不下时丢谁：用户必去或已约到的最重，数据里标“必去”的其次，“必去候选”再次，其余最轻
  const weight = p => (must.has(p.id) || fixed.has(p.id)) ? 10000
    : (p.poi.tags || []).includes('必去') ? 3000
      : (p.poi.tags || []).includes('必去候选') ? 2200 : 1500;

  const days = [];
  for (const d of dateRange(fmtDate(from), fmtDate(to))) {
    days.push({ date: d, ds: fmtDate(d), startPt: hotel, endPt: hotel, startMin: hmToMin(lim.start), endMin: hmToMin(lim.end), notes: [], edge: false, usable: true });
  }
  if (args.arrive) {
    const a = parseAt(args.arrive, '--arrive'), d0 = days[0];
    const leg = estimate(a.pt, hotel, 'taxi', a.min);
    d0.startMin = Math.max(d0.startMin, a.min + 20 + leg.minutes + 45);
    d0.edge = true;
    d0.notes.push(`${minToHm(a.min)} 到${a.pt.name}，出站约 20 分钟，打车约 ${leg.minutes} 分钟到${hotel.name}，放行李后 ${minToHm(d0.startMin)} 出发`);
  }
  if (args.depart) {
    const dp = parseAt(args.depart, '--depart'), dl = days[days.length - 1];
    const buf = stationBuffer(dp.pt);
    const leg = estimate(hotel, dp.pt, 'taxi', dp.min - buf - 60);
    const leave = dp.min - buf - leg.minutes;
    dl.endMin = Math.min(dl.endMin, leave - 20);
    dl.edge = true;
    dl.deadline = true;
    dl.notes.push(`${minToHm(dp.min)} 从${dp.pt.name}走，站内留 ${buf} 分钟，打车约 ${leg.minutes} 分钟，最晚 ${minToHm(leave)} 离开${hotel.name}；景点 ${minToHm(dl.endMin)} 前结束，留 20 分钟取行李`);
  }
  for (const d of days) if (d.endMin - d.startMin < 60) { d.usable = false; d.notes.push('可用时间不足 1 小时，不排景点'); }

  const feasible = (p, i) => {
    const day = days[i];
    if (fixed.has(p.id)) return fixed.get(p.id) === day.ds;
    if (!day.usable) return false;
    const cs = closedState(p.poi, day.date);
    if (cs.closed || cs.partialEssential) return false;
    if (p.poi.dur && day.endMin - day.startMin < p.poi.dur[0]) return false;
    return true;
  };

  const cache = new Map();
  const evalDay = (i, list) => {
    if (!list.length) return { cost: 0, best: null };
    const key = i + '|' + list.map(p => p.id).sort().join(',');
    if (cache.has(key)) return cache.get(key);
    const day = days[i];
    const full = list.filter(p => isFullDay(p.poi));
    let res;
    // 整天景点当天不再排别处；特种兵例外，晚上可以接城里的点
    if (full.length > 1 || (full.length === 1 && pace !== 'fast' && list.some(p => p.poi.zone !== full[0].poi.zone))) res = { cost: Infinity, best: null };
    else {
      const best = bestOrder(list, day.startPt, day.endPt, day.startMin, mode, pace, day.date, 5, false, { dinner: !day.deadline });
      const mains = list.filter(p => isMain(p.poi)).length;
      const heavy = list.filter(p => (p.poi.tags || []).includes('大体力')).length;
      const zones = new Set(list.map(p => p.poi.zone)).size;
      const over = Math.max(0, mains - lim.max);
      const walkOver = Math.max(0, best.walkKm - lim.walk);
      const late = Math.max(0, best.endMin - day.endMin);
      const util = (best.endMin - day.startMin) / Math.max(60, day.endMin - day.startMin);
      res = {
        cost: best.score                                   // 路程、等待、冲突、缩短游览
          + best.viol * 4000                               // 分天时冲突近乎硬约束：宁可不排
          + (late > 30 ? (late - 30) * 40 : 0)             // 晚归超过 30 分钟重罚
          + (day.edge ? best.travel : 0)                   // 到离日路程加倍：首末日就近安排
          + (day.edge ? list.filter(p => estimate(hotel, p, mode, 10 * 60).minutes > 30).length * 120 : 0) // 到离日的点离酒店 30 分钟内
          + (day.edge ? heavy * 150 : 0)                   // 到离日不排大体力点
          + (full.length && day.edge ? 300 : 0)            // 长城、环球这类整天景点不放到离日
          + Math.max(0, heavy - 1) * (pace === 'fast' ? 80 : 300) // 一天最多 1 个大体力点
          + (zones - 1) * 30                               // 少跨片区
          + over * 5000                                    // 主景点数超上限：宁可不排
          + (day.deadline && late > 0 ? 5000 : 0)          // 赶不上车：宁可不排
          + walkOver * 80 + late * 8                       // 步行超限、晚归
          + 150 * util * util,                             // 各天均衡
        best,
      };
    }
    cache.set(key, res);
    return res;
  };

  // 相距 1 公里内（按出入口算）的景点尽量同一天，比如故宫与景山、广场与人民大会堂与国博
  const near = (a, b) => {
    const ga = a.poi.gates ? a.poi.gates : [a], gb = b.poi.gates ? b.poi.gates : [b];
    let m = haversineKm(a, b);
    for (const x of ga) for (const y of gb) m = Math.min(m, haversineKm(x, y));
    return m;
  };
  // 近邻罚 150；数据里 with 字段标明必须同天的（人民大会堂要先进广场）罚 3000
  const pairs = [];
  for (let a = 0; a < pois.length; a++) for (let b = a + 1; b < pois.length; b++) {
    const pa = pois[a].poi, pb = pois[b].poi;
    const must = (pa.with || []).includes(pb.id) || (pb.with || []).includes(pa.id);
    if (must) { pairs.push([pa.id, pb.id, 3000]); continue; }
    if (isFullDay(pa) || isFullDay(pb)) continue;
    if (near(pois[a], pois[b]) < 1.0) pairs.push([pa.id, pb.id, 150]);
  }
  const pairCostFor = (pid, dayIdx) => pairs.reduce((s, [x, y, w]) => {
    const other = x === pid ? y : y === pid ? x : null;
    if (!other) return s;
    const d = where.get(other);
    return s + (d !== undefined && d !== dayIdx ? w : 0);
  }, 0);
  const delta = (i, list, p) => evalDay(i, [...list, p]).cost - evalDay(i, list).cost + pairCostFor(p.id, i);

  // 1. 固定的点先放；2. 其余按“整天景点优先、可选日子少的优先、时长长的优先”逐个放到增量成本最小的那天
  const lists = days.map(() => []);
  const where = new Map();
  for (const p of pois) if (fixed.has(p.id)) {
    const i = days.findIndex(d => d.ds === fixed.get(p.id));
    if (i < 0) throw new Error(`${p.name} 固定的日期 ${fixed.get(p.id)} 不在行程内`);
    lists[i].push(p); where.set(p.id, i);
  }
  const rest = pois.filter(p => !fixed.has(p.id)).map(p => ({ p, feas: days.map((_, i) => i).filter(i => feasible(p, i)) }));
  rest.sort((a, b) => (isFullDay(b.p.poi) - isFullDay(a.p.poi)) || (weight(b.p) - weight(a.p)) || (a.feas.length - b.feas.length) || ((b.p.poi.dur?.[1] || 0) - (a.p.poi.dur?.[1] || 0)));
  const unassigned = [];
  const place = r => {
    let bi = -1, bd = Infinity;
    for (const i of r.feas) { const d = delta(i, lists[i], r.p); if (d < bd) { bd = d; bi = i; } }
    if (bi < 0 || !(bd < weight(r.p))) return false;
    lists[bi].push(r.p); where.set(r.p.id, bi);
    return true;
  };
  for (const r of rest) if (!place(r)) unassigned.push(r);

  // 3. 局部搜索：单点换天、两点互换、未排与已排互换、再试没放下的；
  //    每一步都按总成本判断：各天成本 + 拆散近邻的罚分 + 没排进的景点按重要性罚分
  const total = () => lists.reduce((s, l, i) => s + evalDay(i, l).cost, 0)
    + pairs.reduce((s, [x, y, w]) => s + (where.get(x) !== undefined && where.get(y) !== undefined && where.get(x) !== where.get(y) ? w : 0), 0)
    + unassigned.reduce((s, r) => s + weight(r.p), 0);
  for (let pass = 0; pass < 6; pass++) {
    let moved = false;
    for (const r of rest) {
      const i = where.get(r.p.id);
      if (i === undefined) continue;
      for (const j of r.feas) {
        if (j === i) continue;
        const before = total(), li = lists[i], lj = lists[j];
        lists[i] = li.filter(q => q !== r.p); lists[j] = [...lj, r.p]; where.set(r.p.id, j);
        if (total() < before - 1) { moved = true; break; }
        lists[i] = li; lists[j] = lj; where.set(r.p.id, i);
      }
    }
    for (let a = 0; a < rest.length; a++) for (let b = a + 1; b < rest.length; b++) {
      const pa = rest[a].p, pb = rest[b].p, ia = where.get(pa.id), ib = where.get(pb.id);
      if (ia === undefined || ib === undefined || ia === ib) continue;
      if (!rest[a].feas.includes(ib) || !rest[b].feas.includes(ia)) continue;
      const before = total(), la = lists[ia], lb = lists[ib];
      lists[ia] = la.map(q => q === pa ? pb : q); lists[ib] = lb.map(q => q === pb ? pa : q);
      where.set(pa.id, ib); where.set(pb.id, ia);
      if (total() < before - 1) { moved = true; continue; }
      lists[ia] = la; lists[ib] = lb; where.set(pa.id, ia); where.set(pb.id, ib);
    }
    // 用没排进的景点换掉某天的一个已排景点
    for (let k = unassigned.length - 1; k >= 0; k--) {
      const u = unassigned[k];
      let done = false;
      for (const i of u.feas) {
        for (const q of [...lists[i]]) {
          if (fixed.has(q.id)) continue;
          const rq = rest.find(x => x.p === q);
          const before = total(), li = lists[i];
          lists[i] = li.map(x => x === q ? u.p : x); where.set(u.p.id, i); where.delete(q.id);
          unassigned[k] = rq;
          if (total() < before - 1) { moved = true; done = true; break; }
          lists[i] = li; where.set(q.id, i); where.delete(u.p.id); unassigned[k] = u;
        }
        if (done) break;
      }
    }
    // 插入并挤出：把没排进的景点放进某天，再从那天挤出最拖累的景点（最多 3 个），比如特种兵把长城塞进已满的一天
    const order = [...unassigned].sort((a, b) => weight(b.p) - weight(a.p));
    for (const u of order) {
      if (!unassigned.includes(u)) continue;
      let accepted = false;
      for (const i of u.feas) {
        const before = total();
        const li = lists[i], snapUn = [...unassigned], snapWhere = new Map(where);
        unassigned.splice(unassigned.indexOf(u), 1);
        lists[i] = [...li, u.p]; where.set(u.p.id, i);
        for (let e = 0; e < 3 && !(total() < before - 1); e++) {
          let bestQ = null, bestT = Infinity;
          for (const q of [...lists[i]]) {
            if (q === u.p || fixed.has(q.id)) continue;
            const keep = lists[i];
            lists[i] = keep.filter(x => x !== q); where.delete(q.id); unassigned.push(rest.find(x => x.p === q));
            const t = total();
            unassigned.pop(); where.set(q.id, i); lists[i] = keep;
            if (t < bestT) { bestT = t; bestQ = q; }
          }
          if (!bestQ) break;
          lists[i] = lists[i].filter(x => x !== bestQ); where.delete(bestQ.id); unassigned.push(rest.find(x => x.p === bestQ));
        }
        if (total() < before - 1) { accepted = true; break; }
        lists[i] = li; unassigned.length = 0; unassigned.push(...snapUn); where.clear(); for (const [a, b] of snapWhere) where.set(a, b);
      }
      if (accepted) moved = true;
    }
    for (let k = unassigned.length - 1; k >= 0; k--) if (place(unassigned[k])) { unassigned.splice(k, 1); moved = true; }
    if (!moved) break;
  }

  // 输出
  const last = days[days.length - 1];
  console.log(`## 分天方案（${days[0].ds} 至 ${last.ds}，共 ${days.length} 天；${lim.label}${care ? '，有老人或儿童' : ''}；住${hotel.name}）\n`);
  console.log(`每天上限：主景点 ${lim.max} 个，步行 ${lim.walk} 公里；${lim.start} 出门，${lim.end} 前回酒店。\n`);
  days.forEach((d, i) => {
    const hol = holidayInfo(d.date);
    const tag = [hol.name ? `${hol.name}假期` : '', hol.workday ? '调休上班日' : ''].filter(Boolean).join('，');
    console.log(`### 第 ${i + 1} 天 ${d.ds} 周${WD_ZH[d.date.getDay()]}${tag ? `（${tag}）` : ''}　可用 ${minToHm(d.startMin)}–${minToHm(d.endMin)}`);
    for (const n of d.notes) console.log(`- ${n}`);
    if (!lists[i].length) { console.log(d.usable ? '- 未安排景点，可作机动或休息\n' : ''); return; }
    const best = bestOrder(lists[i], d.startPt, d.endPt, d.startMin, mode, pace, d.date, 7, false, { dinner: !d.deadline });
    console.log('\n| 时间 | 安排 | 交通（估算） | 提示 |');
    console.log('|---|---|---|---|');
    for (const r of best.rows) console.log(`| ${r.from}–${r.to} | ${r.name} | ${r.leg} | ${r.notes} |`);
    const mains = lists[i].filter(p => isMain(p.poi)).length;
    const warn = [];
    if (best.viol) warn.push(`${best.viol} 处冲突（闭馆、停止入场或核心景点已关）`);
    if (mains > lim.max) warn.push(`主景点 ${mains} 个，超过上限 ${lim.max}`);
    if (best.walkKm > lim.walk) warn.push(`步行约 ${best.walkKm} 公里，超过上限 ${lim.walk}`);
    if (best.endMin > d.endMin) warn.push(`约 ${minToHm(best.endMin)} 结束，晚于 ${minToHm(d.endMin)}`);
    const fx = lists[i].filter(p => fixed.has(p.id)).map(p => p.name);
    console.log(`\n结束约 ${minToHm(best.endMin)}；路上 ${best.travel} 分钟；步行约 ${best.walkKm} 公里${fx.length ? `；按你指定固定在这天：${fx.join('、')}` : ''}。`);
    if (best.seasonal.length) console.log(`开放时间按日期取季节：${best.seasonal.join('；')}。`);
    if (warn.length) console.log(`⚠ ${warn.join('；')}`);
    console.log('');
  });
  const splitMust = pairs.filter(([x, y, w]) => w >= 3000 && where.get(x) !== undefined && where.get(y) !== undefined && where.get(x) !== where.get(y));
  for (const [x, y] of splitMust) console.log(`⚠ ${ALL.get(x).name}与${ALL.get(y).name}应同一天，但没能排在一起（多半是固定日期或闭馆冲突），需要手动调整。\n`);
  if (unassigned.length) {
    console.log('## 没排进去的景点');
    for (const r of unassigned) {
      let why = '各天已排满，或加进去会超出体力和时间上限';
      if (!r.feas.length) {
        const allClosed = days.every(d => { const cs = closedState(r.p.poi, d.date); return !d.usable || cs.closed || cs.partialEssential; });
        why = allClosed ? '行程内每天都闭馆或必看部分不开放' : '每天可用时间都不够看完';
      }
      console.log(`- ${r.p.name}：${why}`);
    }
    console.log('');
  }
  console.log('所有耗时为估算，早晚高峰另加 50%。分天结果是初稿，按 zones.md 的经验规则检查后再定；已约到票的点用 --fixed 钉在对应日期。');
}

/** 按实际里程算费用：接入高德后，驾车与公交结果不含费用，用返回的 distance 换算 */
function cmdFare(args) {
  const out = [];
  if (args['taxi-km'] !== undefined) {
    const km = +args['taxi-km'];
    if (!(km >= 0)) throw new Error('--taxi-km 应为公里数');
    const at = args.at ? hmToMin(args.at) : null;
    out.push(`打车 ${km} 公里${args.at ? `（${args.at} 上车）` : ''}：约 ${taxiFare(km, at)} 元（起步 13 元含 3 公里，2.3 元/公里，15 公里以上加收 50%，23:00–5:00 单价加 20%，含 1 元燃油附加费；不含高峰低速等候费）`);
  }
  if (args['metro-km'] !== undefined) {
    const km = +args['metro-km'];
    if (!(km >= 0)) throw new Error('--metro-km 应为公里数');
    out.push(`地铁 ${km} 公里：${metroFare(km)} 元（首都机场线单一票价 25 元，大兴机场线草桥到机场 35 元、商务车厢 50 元，需另计）`);
  }
  if (!out.length) throw new Error('用法：fare --taxi-km <公里> [--at HH:MM] 和/或 --metro-km <公里>');
  for (const l of out) console.log(l);
}

// ---------- 行程卡 HTML ----------
function escHtml(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function mdInline(s) {
  let out = escHtml(s);
  out = out.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  return out;
}
/** 路线点：景点 id、id@门名、锚点 id，或“经度,纬度,名称” */
function resolveRoutePoint(tok) {
  const [idPart, gate] = tok.trim().split('@');
  const pt = resolvePoint(idPart);
  let p = { id: pt.id, name: pt.name, lng: pt.lng, lat: pt.lat, kind: pt.kind };
  if (gate) {
    const g = pt.poi && pt.poi.gates && pt.poi.gates.find(x => x.name.includes(gate.trim()));
    if (!g) throw new Error(`${pt.name} 没有叫“${gate}”的出入口，可选：${pt.poi && pt.poi.gates ? pt.poi.gates.map(x => x.name).join('、') : '无'}`);
    p = { ...p, name: pt.name + g.name, lng: g.lng, lat: g.lat };
  }
  return p;
}

/** 从行程 Markdown 生成行程卡 HTML：每个“## 第 N 天”一张卡，上三分之一地图、下三分之二行程 */
function cmdHtml(args) {
  const file = args._[1];
  if (!file || !existsSync(file)) throw new Error('用法：html <行程.md> [--out <行程.html>]');
  const md = readFileSync(file, 'utf8');
  const lines = md.split(/\r?\n/);
  const title = ((lines.find(l => l.startsWith('# ')) || '# 北京行程').slice(2)).trim();
  // 页头的数据说明照抄 md“一眼看懂”里的那一行，耗时是高德实测还是估算以它为准
  const noteLine = lines.find(l => /^\s*-\s*数据说明[:：]/.test(l));
  const dataNote = noteLine ? noteLine.replace(/^\s*-\s*数据说明[:：]\s*/, '').trim() : '';
  const sections = [];
  let cur = null;
  for (const l of lines) {
    if (l.startsWith('## ')) { cur = { head: l.slice(3).trim(), body: [] }; sections.push(cur); }
    else if (cur) cur.body.push(l);
  }
  const days = sections.filter(s => /^第\s*\d+\s*天/.test(s.head));
  if (!days.length) throw new Error('没找到“## 第 N 天”开头的小节');
  const warnings = [];
  const cards = days.map(s => {
    const intro = [], rows = [], bullets = [];
    let route = [];
    for (const raw of s.body) {
      const l = raw.trim();
      const m = l.match(/^<!--\s*路线[:：](.*?)-->$/);
      if (m) { route = m[1].split('>').map(x => x.trim()).filter(Boolean).map(resolveRoutePoint); continue; }
      if (l.startsWith('<!--')) continue;
      if (l.startsWith('|')) {
        const cells = l.split('|').slice(1, -1).map(c => c.trim());
        if (cells.every(c => /^:?-+:?$/.test(c) || c === '') || cells[0] === '时间') continue;
        rows.push(cells);
      } else if (/^-\s+/.test(l)) bullets.push(l.replace(/^-\s+/, ''));
      else if (l) intro.push(l);
    }
    if (!route.length && rows.length) warnings.push(`“${s.head}”没有路线注释，卡片不画地图`);
    let n = 0;
    const seen = new Map();
    const pts = route.map(p => {
      const base = p.kind !== 'poi';
      let label, exit = false;
      if (base) {
        const t = ALL.get(p.id) && ALL.get(p.id).type;
        label = t === 'station' ? '站' : t === 'airport' ? '机' : '住';
      } else if (seen.has(p.id)) {
        exit = true; // 同一景点的第二个点是出口：画小圆点，不再编号
        label = String(seen.get(p.id));
      } else {
        seen.set(p.id, ++n);
        label = String(n);
      }
      return { name: p.name, lat: p.lat, lng: p.lng, label, base, exit };
    });
    return { head: s.head, intro, rows, bullets, pts };
  });

  const cardHtml = cards.map((c, i) => {
    const rows = c.rows.map(r => {
      const [time, what, how, tip] = [r[0] || '', r[1] || '', r[2] || '', r[3] || ''];
      const meta = [how && `<span class="how">${mdInline(how)}</span>`, tip && `<span class="tip">${mdInline(tip)}</span>`].filter(Boolean).join('');
      return `<li><div class="time">${mdInline(time)}</div><div class="what"><div class="place">${mdInline(what)}</div>${meta ? `<div class="meta">${meta}</div>` : ''}</div></li>`;
    }).join('');
    return `<section class="card">
  ${c.pts.length ? `<div class="map" id="map${i}"></div>` : ''}
  <div class="itin">
    <h2>${mdInline(c.head)}</h2>
    ${c.intro.map(p => `<p class="intro">${mdInline(p)}</p>`).join('')}
    ${rows ? `<ol class="rows">${rows}</ol>` : ''}
    ${c.bullets.length ? `<ul class="notes">${c.bullets.map(b => `<li>${mdInline(b)}</li>`).join('')}</ul>` : ''}
  </div>
</section>`;
  }).join('\n');

  const data = JSON.stringify(cards.map(c => c.pts)).replace(/</g, '\\u003c');
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(title)}</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">
<style>
/* 样式由用户 2026-12-02 定稿（见工程 CLAUDE.md“工作约定”），只有用户要求时才改 */
:root { --bg:#f6f5f1; --card:#fffef8; --ink:#1f1f1d; --muted:#6b6a64; --line:#e4e2da; --accent:#2f6fde; --base:#c2410c; --time:#cb4042; --mapline:#d6d3ca; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--ink); font:15px/1.6 -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif; }
header { max-width:760px; margin:0 auto; padding:96px 64px 8px; }
header h1 { font-size:22px; font-weight:600; margin:0 0 4px; }
header p { margin:0; color:var(--muted); font-size:13px; }
main { max-width:760px; margin:0 auto; padding:8px 64px 40px; display:flex; flex-direction:column; gap:20px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:14px; overflow:hidden; break-inside:avoid; page-break-inside:avoid; }
.map { margin:12px 12px 0; height:260px; background:#efefec; border:1px solid var(--mapline); border-radius:10px; overflow:hidden; }
/* 底图套色：高德标准图褪成偏灰白的低饱和色，只作用于瓦片，路线与编号保持原色 */
.map .leaflet-tile-pane { filter: grayscale(.85) brightness(1.06) contrast(.86); }
.itin { padding:16px 18px 18px; }
.itin h2 { font-size:18px; font-weight:600; margin:0 0 6px; }
.intro { margin:0 0 10px; color:#3d3c38; }
.rows { list-style:none; margin:0; padding:0; border-top:1px solid var(--line); }
.rows li { display:grid; grid-template-columns:104px minmax(0,1fr); gap:10px; padding:9px 0; border-bottom:1px solid var(--line); }
.time { font-variant-numeric:tabular-nums; color:var(--time); font-weight:600; font-size:14px; }
.place { font-weight:600; }
.meta { display:flex; flex-direction:column; gap:2px; margin-top:2px; font-size:13px; color:var(--muted); }
.how::before { content:"交通："; }
.tip::before { content:"提示："; }
.notes { margin:12px 0 0; padding-left:18px; font-size:13.5px; color:#3d3c38; }
.notes li { margin:3px 0; }
.pin { background:var(--accent); color:#fff; border:2px solid #fff; border-radius:50%; font:600 12px/22px sans-serif; text-align:center; box-shadow:0 1px 3px rgba(0,0,0,.35); }
.pin.base { background:var(--base); }
.maptip { position:absolute; left:8px; bottom:8px; z-index:500; background:rgba(255,255,255,.9); font-size:12px; padding:2px 6px; border-radius:6px; color:var(--muted); }
footer { max-width:760px; margin:0 auto; padding:0 64px 128px; color:var(--muted); font-size:12px; }
@media (max-width:520px) {
  .rows li { grid-template-columns:1fr; gap:2px; }
  /* 手机窄屏保留原边距，否则正文太窄 */
  header { padding:24px 16px 8px; } main { padding:8px 16px 40px; } footer { padding:0 16px 32px; }
}
@media print { body { background:#fff; } .card { border-color:#ccc; } }
</style>
</head>
<body>
<header><h1>${escHtml(title)}</h1><p>每张卡片上方是当天路线（按顺序编号，直线示意，不是实际道路），下方是时间表。${dataNote ? mdInline(dataNote.replace(/[。.]?$/, '。')) : ''}预约表、预算和出发前复查清单在同名 Markdown 文件里。</p></header>
<main>
${cardHtml}
</main>
<footer>地图底图来自高德地图，需要联网显示；没有网络时只显示路线点。由 beijing-trip skill 生成。</footer>
<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>
<script>
const ROUTES = ${data};
function sizeMaps() {
  document.querySelectorAll('.card').forEach(card => {
    const map = card.querySelector('.map'); const itin = card.querySelector('.itin');
    if (map && itin) map.style.height = Math.max(220, Math.min(420, Math.round(itin.offsetHeight / 2))) + 'px';
  });
}
sizeMaps();
const MAPS = [];
function fit(m) { if (m.ll.length === 1) m.map.setView(m.ll[0], 15); else m.map.fitBounds(m.ll, { padding: [28, 28], maxZoom: 16 }); }
function refit() { sizeMaps(); MAPS.forEach(m => { m.map.invalidateSize(); fit(m); }); }
if (window.L) {
  ROUTES.forEach((pts, i) => {
    const el = document.getElementById('map' + i);
    if (!el || !pts.length) return;
    const map = L.map(el, { scrollWheelZoom: false, attributionControl: true });
    let tileFailed = false;
    L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}', { subdomains: '1234', maxZoom: 18, attribution: '© 高德地图' })
      .on('tileerror', () => { if (!tileFailed) { tileFailed = true; const n = document.createElement('div'); n.className = 'maptip'; n.textContent = '底图加载失败，仅显示路线点'; el.appendChild(n); } })
      .addTo(map);
    const ll = pts.map(p => [p.lat, p.lng]);
    L.polyline(ll, { color: '#2f6fde', weight: 4, opacity: 0.85 }).addTo(map);
    pts.forEach(p => {
      if (p.exit) { L.circleMarker([p.lat, p.lng], { radius: 5, color: '#2f6fde', weight: 2, fillColor: '#fff', fillOpacity: 1 }).bindTooltip(p.label + ' ' + p.name + '（出）').addTo(map); return; }
      L.marker([p.lat, p.lng], { icon: L.divIcon({ className: 'pin' + (p.base ? ' base' : ''), html: p.label, iconSize: [26, 26], iconAnchor: [13, 13] }), zIndexOffset: p.base ? 0 : 500 }).bindTooltip(p.label + ' ' + p.name).addTo(map);
    });
    const m = { map, ll };
    MAPS.push(m);
    fit(m);
  });
} else {
  document.querySelectorAll('.map').forEach(el => { el.innerHTML = '<div class="maptip">地图组件没加载，请联网后刷新</div>'; el.style.position = 'relative'; });
}
window.addEventListener('load', refit);
let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(refit, 150); });
window.addEventListener('beforeprint', refit);
</script>
</body>
</html>
`;
  const out = args.out || file.replace(/\.md$/i, '') + '.html';
  writeFileSync(out, html);
  console.log(`已生成 ${out}：${cards.length} 张行程卡，其中 ${cards.filter(c => c.pts.length).length} 张带地图。`);
  for (const w of warnings) console.log(`⚠ ${w}`);
}

function cmdNear(args) {
  const p = resolvePoint(args._[1]);
  const n = +(args.n || 8);
  const list = POIS.map(q => ({ q, d: haversineKm(p, q) })).sort((a, b) => a.d - b.d).slice(0, n);
  console.log(`离 ${p.name} 最近的景点：`);
  for (const { q, d } of list) console.log(`- ${q.name}（${q.id}，${q.zone}）${d.toFixed(1)} 公里`);
}

/**
 * 天安门升旗按日出、降旗按日落。NOAA 太阳位置算法，天安门 WGS84 约 39.9055N 116.3976E，东八区。
 * 与天安门地区管委会公布的 2026 年 11 月、12 月及夏至时刻相比误差在 20 秒内；正式时刻以管委会每月公布为准。
 */
function sunTimes(date, lat = 39.9055, lng = 116.3976, tz = 8) {
  const rad = Math.PI / 180, deg = 180 / Math.PI;
  const jd0 = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000 + 2440587.5;
  const solve = rising => {
    let t = rising ? 6 : 18;
    for (let k = 0; k < 3; k++) {
      const T = (jd0 + (t - tz) / 24 - 2451545) / 36525;
      const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
      const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
      const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
      const C = Math.sin(M * rad) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * M * rad) * (0.019993 - 0.000101 * T) + Math.sin(3 * M * rad) * 0.000289;
      const omega = 125.04 - 1934.136 * T;
      const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(omega * rad);
      const eps = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60 + 0.00256 * Math.cos(omega * rad);
      const decl = Math.asin(Math.sin(eps * rad) * Math.sin(lambda * rad)) * deg;
      const yv = Math.tan(eps / 2 * rad) ** 2;
      const eqTime = 4 * deg * (yv * Math.sin(2 * L0 * rad) - 2 * e * Math.sin(M * rad) + 4 * e * yv * Math.sin(M * rad) * Math.cos(2 * L0 * rad) - 0.5 * yv * yv * Math.sin(4 * L0 * rad) - 1.25 * e * e * Math.sin(2 * M * rad));
      const H = Math.acos((Math.cos(90.833 * rad) - Math.sin(lat * rad) * Math.sin(decl * rad)) / (Math.cos(lat * rad) * Math.cos(decl * rad))) * deg;
      const noon = 720 - 4 * lng - eqTime + tz * 60;
      t = (rising ? noon - 4 * H : noon + 4 * H) / 60;
    }
    return Math.round(t * 60);
  };
  return { rise: solve(true), set: solve(false) };
}
function* dateRange(s, e) {
  const end = parseDate(e);
  for (let d = parseDate(s); d <= end; d.setDate(d.getDate() + 1)) yield new Date(d);
}
function cmdCalendar(args) {
  const spec = args._[1];
  if (!spec) throw new Error('用法：calendar YYYY-MM-DD[..YYYY-MM-DD]');
  const [s, e = s] = spec.split('..');
  console.log('| 日期 | 星期 | 节假日 / 事件 | 当天闭馆 | 部分不开放 | 升旗 / 降旗 |');
  console.log('|---|---|---|---|---|---|');
  for (const d of dateRange(s, e)) {
    const ds = fmtDate(d), wd = WD[d.getDay()], md = mmdd(d);
    const hol = holidayInfo(d);
    const events = [];
    if (!hol.known) events.push('holidays.json 未收录该年份，需联网查节假日');
    if (hol.name) events.push(`【${hol.name}假期】`);
    if (hol.workday) events.push('调休上班日');
    for (const p of (HOLIDAYS && HOLIDAYS.periods) || []) if (inRange(md, p.from, p.to)) events.push(`${p.name}：${p.note}`);
    if ((wd === 'Sat' || wd === 'Sun') && !hol.workday) events.push('周末：热门点人多，北大可约');
    const closed = [], partial = [];
    for (const p of POIS) {
      const cs = closedState(p, d);
      if (cs.closed) closed.push(p.name);
      else if (cs.partial) partial.push(`${p.name}${cs.partial}`);
    }
    const closedTxt = closed.length ? closed.slice(0, 10).join('、') + (closed.length > 10 ? ` 等 ${closed.length} 处` : '') : '无';
    const sun = sunTimes(d);
    console.log(`| ${ds} | 周${WD_ZH[d.getDay()]} | ${events.join('；') || '—'} | ${closedTxt} | ${partial.join('、') || '—'} | ${minToHm(sun.rise)} / ${minToHm(sun.set)} |`);
  }
  console.log('\n法定节假日的周闭馆日通常照常开放，以当年公告为准；“部分不开放”指园内院落或核心景点，公园本身照开。');
  console.log('升旗按日出、降旗按日落计算，与管委会公布时刻相差通常不到 1 分钟；看升旗需提前 60 到 90 分钟到安检口，节假日提前 2 小时。');
}

function cmdLink(args) {
  const p = resolvePoint(args._[1]);
  const name = encodeURIComponent(p.name);
  console.log(`${p.name}：https://uri.amap.com/marker?position=${p.lng},${p.lat}&name=${name}&src=beijing-trip&coordinate=gaode&callnative=1`);
  if (args.from) {
    const f = resolvePoint(args.from);
    const mode = args.mode || 'bus';
    console.log(`${f.name} → ${p.name}（${mode}）：https://uri.amap.com/navigation?from=${f.lng},${f.lat},${encodeURIComponent(f.name)}&to=${p.lng},${p.lat},${name}&mode=${mode}&policy=0&src=beijing-trip&coordinate=gaode&callnative=1`);
  }
  if (p.poi && p.poi.gates) {
    for (const g of p.poi.gates) console.log(`  ${g.name}：https://uri.amap.com/marker?position=${g.lng},${g.lat}&name=${encodeURIComponent(p.name + g.name)}&src=beijing-trip&coordinate=gaode&callnative=1`);
  }
}

const COMMANDS = { list: cmdList, info: cmdInfo, dist: cmdDist, eta: cmdEta, matrix: cmdMatrix, order: cmdOrder, days: cmdDays, fare: cmdFare, near: cmdNear, calendar: cmdCalendar, link: cmdLink, html: cmdHtml };

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (!cmd || !COMMANDS[cmd]) {
    console.log('用法：node plan.mjs <list|info|dist|eta|matrix|order|days|fare|near|calendar|link|html> ...（详见文件头注释）');
    process.exit(cmd ? 1 : 0);
  }
  try { COMMANDS[cmd](args); }
  catch (e) { console.error(`错误：${e.message}`); process.exit(1); }
}
main();
