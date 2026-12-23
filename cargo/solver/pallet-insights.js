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

export function renderComparisons(host, input, result, labels, apply) {
  const base = summary(result);
  const worker = new Worker(new URL('./pallet-insights.js?v=pallet-3', import.meta.url), { type: 'module' });
  host.hidden = false;
  host.innerHTML = `<div class="cardhead"><div><h2>托盘方案对比</h2>
    <div class="sub">按原箱体积计算，点击方案查看各款数量及门口余长。</div></div>
    <button class="ghost" type="button">停止试算</button></div>
    <div class="trial-rows"></div>
    <div class="trial-note"><span role="status">正在逐项试算…</span> 各项单独更改一个条件，完整重算可能找到更优方案。<br>
    请核实柜门净高、进叉余量、包装和托盘承重。试算不会自动修改参数。</div>`;
  const rows = host.querySelector('.trial-rows');
  const stop = host.querySelector('button');
  function add(row, current = false) {
    const { goal, conservative, stock, height } = row;
    const title = row.withoutTopOff
      ? '仅装整托'
      : row.oneLayer
        ? '柜内只补一层'
        : current
          ? '当前 · ' + labels[input.optimizationGoal]
          : stock
            ? `仅 ${stock.l} × ${stock.w} · ${stock.qty} 托`
            : height
              ? `含托限高 ${height.maxH} mm`
              : conservative
                ? '保守 · 正放留边'
                : labels[goal];
    const detail = document.createElement('details');
    const label = document.createElement('summary');
    const diff = row.count - base.count;
    const delta = diff ? `（${diff > 0 ? '+' : ''}${diff}）` : '';
    const saved = base.pallets - row.pallets;
    const saving =
      saved > 0 && row.counts.every((n, i) => n >= base.counts[i])
        ? ' · 省 ' + saved + ' 托'
        : saved < 0 && base.counts.every((n, i) => n >= row.counts[i])
          ? ' · 当前省 ' + -saved + ' 托'
          : '';
    const missing = input.products.filter((b, i) => b.q && !row.counts[i]).map(b => b.sku);
    label.textContent =
      title +
      ' · ' +
      row.count +
      ' 箱' +
      delta +
      ' · ' +
      (row.ratio * 100).toFixed(1) +
      '% · ' +
      row.used +
      ' 柜 ' +
      row.pallets +
      ' 托' +
      (input.pallet.topOff?.enabled ? ' · 含补装 ' + row.topOffCount + ' 箱' : '') +
      saving;
    detail.append(label);
    const counts = input.products.map((b, i) => b.sku + ' ' + row.counts[i] + '/' + b.q).join(' · ');
    const doors = row.door.map((mm, i) => '柜 ' + (i + 1) + ' 余 ' + mm + ' mm').join(' · ');
    detail.append(counts + (doors ? ' ｜ ' + doors : ''));
    const line = document.createElement('div');
    line.append(detail);
    if (height || missing.length) {
      const note = document.createElement('small');
      note.textContent = [
        height &&
          `${height.sku} 同向 ${height.layers} 层的临界高度${input.container.doorHeightMm == null ? ' · 门高待核实' : ''}`,
        missing.length && '未装 ' + missing.join('、'),
      ]
        .filter(Boolean)
        .join(' · ');
      if (missing.length) note.style.color = '#9c4c00';
      label.append(note);
    }
    if (!current && !stock && !row.withoutTopOff && !row.oneLayer) {
      const button = document.createElement('button');
      button.className = 'ghost';
      button.type = 'button';
      button.textContent = height ? '确认调高' : '采用重算';
      button.setAttribute('aria-label', button.textContent + ' · ' + title);
      button.onclick = () => apply(row);
      line.append(button);
    }
    rows.append(line);
  }
  const finish = message => {
    worker.terminate();
    stop.hidden = true;
    host.querySelector('[role=status]').textContent = message;
  };
  add(base, true);
  stop.onclick = () => finish('试算已停止。');
  worker.onmessage = ({ data }) => {
    if (data.row) add(data.row);
    if (data.done) finish(data.skipped ? '有 ' + data.skipped + ' 项未获得有效试算结果。' : '试算完成。');
  };
  worker.onerror = () => finish('试算中断，当前方案不受影响。');
  worker.postMessage({ input, base });
  return () => {
    worker.terminate();
    host.hidden = true;
    host.replaceChildren();
  };
}
