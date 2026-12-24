// Plain text cells are prefixed when spreadsheet software could treat them as
// formulas. Numeric coordinates remain numbers and all text is CSV-escaped.
const cell = value => {
  const text = String(value ?? '');
  const safe = typeof value === 'string' && /^[=+@\-\t\r]/.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
};

export function sceneAtLoadingStep(result, containerIndex, count) {
  const steps = result.loadingSteps.filter(step => step.containerIndex === containerIndex).slice(0, Math.max(0, count));
  const indices = new Set(steps.flatMap(step => step.placementIndices));
  const pallets = new Set(steps.filter(step => step.kind === 'pallet').map(step => step.palletId));
  let index = 0;
  return result.sceneItems.filter(item => {
    // Placement indices are global, including cartons in other containers.
    if (item.kind === 'cargo') {
      const placementIndex = index++;
      return item.containerIndex !== containerIndex || indices.has(placementIndex);
    }
    return item.containerIndex !== containerIndex || pallets.has(item.id);
  });
}

// The pallet number stays consecutive even when several loose cartons are
// loaded between two pallets. Never replace the original operation sequence.
export function palletBatches(result) {
  const cabinets = new Map();
  for (const step of result.loadingSteps) {
    if (!cabinets.has(step.containerIndex)) cabinets.set(step.containerIndex, []);
    const list = cabinets.get(step.containerIndex);
    if (step.topOff) {
      const deck = list.at(-1);
      if (!deck || deck.palletId !== step.palletId) throw new Error('补装箱与当前托号不匹配。');
      deck.topOffSteps.push(step);
    } else {
      list.push({ ...step, palletNumber: list.length + 1, topOffSteps: [] });
    }
  }
  return cabinets;
}

export const topOffNotice = '整托就位后逐箱补装，再装下一托。卸货按步骤逆序，先取补装箱再移托。请现场核实箱顶承重、进柜举升空间、人员通道和固定措施。';

export function loadingStepsCsv(input, result) {
  if (!result.audit?.valid || !result.operations?.valid) throw new Error('没有通过校验的装载步骤可导出。');
  const topOff = input.mode === 'pallet' && input.pallet?.topOff?.enabled;
  const rows = [['货柜', '装载步骤', '类型', '产品/托盘', '箱数', '装卸组', 'X(mm)', 'Y(mm)', 'Z(mm)', '长(mm)', '宽(mm)', '高(mm)']];
  const cabinets = topOff && palletBatches(result);
  if (topOff) rows[0].push('所属托号', '所属托盘', '卸货步骤', '补装搬运箱底距柜底(mm)');
  const totals = [];
  function add(step, batch, last) {
    const pallet = step.kind === 'pallet';
    const row = [step.containerIndex + 1, step.sequence, pallet ? '整托' : step.topOff ? '柜内补装' : '单箱',
      pallet ? step.palletId : input.products[step.productIndex].sku,
      step.cartonCount, step.priorityGroup, step.x, step.y, step.z, step.lengthMm, step.widthMm, step.heightMm];
    if (batch) row.push(batch.palletNumber, batch.palletId, last + 1 - step.sequence, step.carryZMm);
    rows.push(row);
  }
  if (topOff) {
    for (const [ci, list] of cabinets) {
      const base = list.reduce((n,s) => n + s.cartonCount, 0);
      const extra = list.reduce((n,s) => n + s.topOffSteps.length, 0);
      for (const batch of list) {
        add(batch, batch, list.length + extra);
        for (const step of batch.topOffSteps) add(step, batch, list.length + extra);
      }
      totals.push([ci + 1, list.length, base, extra, base + extra]);
    }
    rows.push([], ['货柜', '托数', '整托箱数', '补装箱数', '合计箱数'], ...totals,
      ['说明', '坐标均从柜底柜头侧起算，整托高度不含补装箱。' + topOffNotice]);
  } else {
    for (const step of result.loadingSteps) add(step);
  }
  rows.push([], ['未装明细', '数量', '原因']);
  for (const item of result.unloaded) rows.push([input.products[item.productIndex].sku, item.remaining, item.reason]);
  rows.push([], ['求解器', result.solverVersion], ['布局指纹', result.layoutFingerprint],
    ['说明', '卸货按每柜步骤逆序；本清单不是运输安全认证。']);
  for (const warning of new Set([...result.warnings, ...result.audit.warnings, ...result.operations.warnings])) rows.push(['警告', warning]);
  return '\ufeff' + rows.map(row => row.map(value => cell(globalThis.cargoText?.(value) ?? value)).join(',')).join('\r\n');
}
