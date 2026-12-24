import { solvePlan } from './engine.js?v=pallet-3';
import { heightCandidates } from './pallet-heights.js?v=pallet-3';

export function summary(result) {
  if (!result.audit?.valid || !result.operations?.valid) throw new Error('试算未通过校验');
  return {
    counts: result.loadedByProduct,
    count: result.placements.length,
    topOffCount: result.metrics.topOffCount ?? 0,
    ratio: result.metrics.volumeRatio,
    pallets: result.palletsUsed,
    used: result.metrics.containersUsed,
    door: result.metrics.containerDiagnostics.map(d => Math.round(d.continuousDoorFreeMm)),
  };
}

// Trials never change the accepted plan, its fingerprint, or its share URL.
export async function comparePalletPlans(input, base, report, run = solvePlan) {
  const p = input.pallet;
  const options = [];
  if (p.topOff?.enabled) {
    options.push({ withoutTopOff: true });
    if (p.topOff.maxLayers !== 1) options.push({ oneLayer: true });
  }
  for (const goal of ['balanced-volume', 'max-volume']) {
    if (goal !== input.optimizationGoal) options.push({ goal });
  }
  const complete = base.count === input.products.reduce((n, b) => n + b.q, 0);
  if (complete && base.pallets > 1 && input.optimizationGoal !== 'min-pallets')
    options.push({ goal: 'min-pallets' });
  if (!p.conservative) options.push({ conservative: true });
  if (p.alternatives?.length) {
    for (const { l, w, qty } of [p, ...p.alternatives]) options.push({ stock: { l, w, qty } });
  }
  if (!p.topOff?.enabled && (!complete || base.pallets > 1)) {
    for (const height of heightCandidates(input)) options.push({ height });
  }
  const deadline = performance.now() + 16000;
  let skipped = 0;
  for (const option of options) {
    if (performance.now() >= deadline) {
      skipped++;
      continue;
    }
    const pallet = { ...p };
    if (option.withoutTopOff) delete pallet.topOff;
    if (option.oneLayer) pallet.topOff = { ...p.topOff, maxLayers: 1 };
    if (option.conservative) pallet.conservative = true;
    if (option.height) pallet.maxH = option.height.maxH;
    if (option.stock) Object.assign(pallet, option.stock, { alternatives: [] });
    const trial = { ...input, pallet, optimizationGoal: option.goal ?? input.optimizationGoal };
    try {
      const result = await run(trial, { deadline, budgetMs: 3000, maxAttempts: 2, skipLayer: true });
      if (
        !result.search.validCandidates ||
        (!result.placements.length && result.search.stopReason !== 'completed')
      ) {
        skipped++;
        continue;
      }
      let row = summary(result);
      // The current solution is also feasible for the volume-only objective.
      if (option.goal === 'max-volume' && base.ratio > row.ratio) row = base;
      if (option.goal === 'min-pallets' && (row.count < base.count || row.pallets > base.pallets)) row = base;
      report({ ...option, ...row });
    } catch {
      skipped++;
    }
  }
  return skipped;
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = async ({ data }) => {
    const skipped = await comparePalletPlans(data.input, data.base, row => self.postMessage({ row }));
    self.postMessage({ done: true, skipped });
  };
}

const css = `
#palletComparisons{container-type:inline-size;font-size:13px;font-variant-numeric:tabular-nums}
#palletComparisons .trial-head,#palletComparisons .trial-info{display:flex;align-items:center;justify-content:space-between;gap:6px 12px;flex-wrap:wrap;padding:10px 14px}
#palletComparisons h2{font-size:14px;margin:0}
#palletComparisons .trial-head span{font-size:12px;color:var(--muted);margin-inline-end:auto}
#palletComparisons button{padding:7px 10px;font-size:12px}
#palletComparisons .trial-cols{display:grid;grid-template-columns:minmax(0,1fr) repeat(2,14%) 16% 20%;align-items:center;gap:8px;padding:10px 14px;text-align:end;overflow-wrap:anywhere}
#palletComparisons .trial-cols>:first-child{text-align:start}
#palletComparisons .trial-labels{font-size:12px;background:var(--bg);color:var(--muted);padding-block:6px}
#palletComparisons details{border-bottom:1px solid var(--line);overflow-wrap:anywhere}
#palletComparisons details:first-child{background:var(--blue2)}
#palletComparisons summary{cursor:pointer;list-style:none}
#palletComparisons summary::-webkit-details-marker{display:none}
#palletComparisons summary:hover{color:var(--blue)}
#palletComparisons summary b{font-weight:600;position:relative;padding-inline-start:15px}
#palletComparisons summary b:before{content:'›';position:absolute;inset-inline-start:0;top:0;line-height:1;color:var(--muted);font-size:17px}
#palletComparisons details[open] summary b:before{transform:rotate(90deg)}
#palletComparisons summary small{display:block;font-size:12px;font-weight:400;color:var(--amber)}
#palletComparisons .trial-info,#palletComparisons .trial-note{font-size:12px;line-height:1.6;color:var(--muted)}
#palletComparisons .trial-info{padding-top:0}
#palletComparisons .trial-info>div{flex:1 1 210px}
#palletComparisons .trial-note{padding:9px 14px}
#palletComparisons .trial-cols small.trial-key{display:none}
@container(max-width:680px){
  #palletComparisons .trial-labels{display:none}
  #palletComparisons summary.trial-cols{grid-template-columns:repeat(2,minmax(0,1fr));align-items:end;text-align:start;gap:8px 16px}
  #palletComparisons summary b{grid-column:1/-1;font-size:14px}
  #palletComparisons .trial-cols small.trial-key{display:block;color:var(--muted);margin-bottom:2px}
  #palletComparisons summary span{font-size:14px;font-weight:600;color:var(--text)}
  #palletComparisons button{min-height:40px}
}`;

function trialTitle(row, top, labels, current) {
  if (current) {
    if (!top?.enabled) return '当前方案';
    return top.maxLayers ? '当前 · 补装最多 ' + top.maxLayers + ' 层' : '当前 · 自动补装';
  }
  if (row.withoutTopOff) return '关闭补装';
  if (row.oneLayer) return '只补一层';
  if (row.stock) return `仅 ${row.stock.l} × ${row.stock.w} · ${row.stock.qty} 托`;
  if (row.height) return `含托限高 ${row.height.maxH} mm`;
  if (row.conservative) return '保守 · 正放留边';
  return labels[row.goal];
}

export function renderComparisons(host, input, result, labels, apply) {
  const base = summary(result);
  const ordered = input.products.reduce((sum, product) => sum + product.q, 0);
  const top = input.pallet.topOff;
  host.hidden = false;
  const headings = ['已装', '剩余', '利用率', '柜 / 托'];
  host.innerHTML = `<style>${css}</style><div class="trial-head"><h2>托盘方案对比</h2>
    <span role="status">正在逐项试算…</span><button class="ghost" type="button">停止试算</button></div>
    <div class="trial-cols trial-labels"><span>方案</span>${headings.map(h => '<span>' + h + '</span>').join('')}</div>
    <div class="trial-rows"></div>
    <div class="trial-note">按原箱体积计算。展开查看各款数量、门口余长或采用方案重算。试算仅供比较，实际柜门、进叉空间和承重须复核。</div>`;
  const rows = host.querySelector('.trial-rows');
  const stop = host.querySelector('button');
  const status = host.querySelector('[role=status]');
  function add(row, current = false) {
    const { stock, height } = row;
    const title = trialTitle(row, top, labels, current);
    const detail = document.createElement('details');
    const label = document.createElement('summary');
    const diff = row.count - base.count;
    const delta = diff ? ` · 比当前${diff > 0 ? '多' : '少'}装 ${Math.abs(diff)} 箱` : '';
    const saved = base.pallets - row.pallets;
    const saving =
      saved > 0 && row.counts.every((n, i) => n >= base.counts[i])
        ? ' · 省 ' + saved + ' 托'
        : saved < 0 && base.counts.every((n, i) => n >= row.counts[i])
          ? ' · 当前省 ' + -saved + ' 托'
          : '';
    const missing = input.products.filter((b, i) => b.q && !row.counts[i]).map(b => b.sku);
    label.className = 'trial-cols';
    const name = document.createElement('b');
    name.textContent = title;
    label.append(name);
    const utilization = (row.ratio * 100).toFixed(1) + '%';
    const values = [row.count, ordered - row.count, utilization, row.used + ' / ' + row.pallets];
    for (const [index, value] of values.entries()) {
      const cell = document.createElement('span');
      const key = document.createElement('small');
      key.className = 'trial-key';
      key.textContent = headings[index];
      const number = document.createElement('bdi');
      number.dir = 'ltr';
      number.textContent = value;
      cell.append(key, number);
      label.append(cell);
    }
    detail.append(label);
    const counts = input.products.map((b, i) => b.sku + ' ' + row.counts[i] + '/' + b.q).join(' · ');
    const doors = row.door.map((mm, i) => '柜 ' + (i + 1) + ' 余 ' + mm + ' mm').join(' · ');
    const line = document.createElement('div');
    line.className = 'trial-info';
    const info = document.createElement('div');
    const split = top?.enabled ? ` · 整托 ${row.count - row.topOffCount} 箱 + 补装 ${row.topOffCount} 箱` : '';
    const description = labels[row.goal ?? input.optimizationGoal] + split + delta + saving;
    info.append(description, document.createElement('br'), counts);
    if (doors) info.append(document.createElement('br'), doors);
    line.append(info);
    if (height || missing.length) {
      const note = document.createElement('small');
      note.textContent = [
        height &&
          `${height.sku} 同向 ${height.layers} 层的临界高度${input.container.doorHeightMm == null ? ' · 门高待核实' : ''}`,
        missing.length && '未装 ' + missing.join('、'),
      ]
        .filter(Boolean)
        .join(' · ');
      name.append(note);
    }
    if (!current && !stock) {
      const button = document.createElement('button');
      button.className = 'ghost';
      button.type = 'button';
      button.textContent = height ? '确认调高' : '采用重算';
      button.setAttribute('aria-label', button.textContent + ' · ' + title);
      button.onclick = () => apply(row);
      line.append(button);
    }
    detail.append(line);
    rows.append(detail);
  }
  let worker;
  const finish = message => {
    if (worker) {
      worker.onmessage = worker.onerror = null;
      worker.terminate();
      worker = null;
    }
    stop.hidden = true;
    status.textContent = message;
  };
  add(base, true);
  stop.onclick = () => finish('试算已停止。');
  const interrupted = () => finish('试算中断，当前方案不受影响。');
  try {
    worker = new Worker(import.meta.url, { type: 'module' });
    worker.onmessage = ({ data }) => {
      if (data.row) add(data.row);
      if (data.done) finish(data.skipped ? '有 ' + data.skipped + ' 项未获得有效试算结果。' : '试算完成。');
    };
    worker.onerror = interrupted;
    worker.postMessage({ input, base });
  } catch {
    interrupted();
  }
  return () => {
    if (worker) finish('');
    host.hidden = true;
    host.replaceChildren();
  };
}
