function renderProductList(body, products, openIndex = -1) {
  body.innerHTML = products.map((p, i) => {
    const name = escapeHtml(p.name), sku = escapeHtml(p.sku);
    const color = /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : 'var(--blue)';
    const number = (key, label, limits = 'min="1"') =>
      `<label>${label}<input type="number" data-i="${i}" data-k="${key}" value="${escapeHtml(p[key] ?? '')}" ${limits}></label>`;
    const option = (key, label) =>
      `<label><input type="checkbox" data-i="${i}" data-k="${key}" ${p[key] ? 'checked' : ''}>${label}</label>`;
    return `<div class="product-line">
      <div class="product-heading">
        <button type="button" class="product-toggle" aria-expanded="${openIndex === i}" aria-controls="productEdit${i}" title="编辑 ${name} · ${sku}">
          <i style="background:${color}"></i>
          <span class="product-identity">
            <span><strong>${name}</strong><small>${sku}</small></span>
            <small class="product-size"></small>
          </span>
          <span class="product-load" hidden></span>
        </button>
        ${number('q', '订单数量', `class="qty" min="1" aria-label="${name} 订单数量"`)}
      </div>
      <div class="product-edit" id="productEdit${i}" ${openIndex === i ? '' : 'hidden'}>
        <div class="product-breakdown" hidden></div>
        <div class="product-fields">
          ${number('l', '长 mm')}${number('w', '宽 mm')}${number('h', '高 mm')}
          ${number('kg', '单箱重量 kg', 'min="0.001" step="0.1"')}
          ${number('group', '装卸组', 'min="1" max="99"')}
          ${number('maxLayers', '最大层数', 'min="1" max="99"')}
          ${number('maxTopKg', '箱顶允许承重 kg', 'min="0" max="100000" step="0.1" placeholder="未填写"')}
        </div>
        <div class="product-options">
          ${option('rotate', '水平旋转')}${option('side', '侧装')}${option('stackable', '堆叠')}
          <button type="button" data-remove="${i}" aria-label="删除 ${sku}">移除</button>
        </div>
      </div>
    </div>`;
  }).join('') || '<div class="product-empty">点击「添加产品」录入第一款货物</div>';

  for (const line of body.querySelectorAll('.product-line')) {
    const toggle = line.querySelector('.product-toggle'), editor = line.querySelector('.product-edit');
    toggle.onclick = () => {
      editor.hidden = !editor.hidden;
      toggle.setAttribute('aria-expanded', String(!editor.hidden));
    };
    const dimensions = ['l', 'w', 'h'].map(k => line.querySelector(`[data-k="${k}"]`));
    const group = line.querySelector('[data-k="group"]');
    const updateSize = () => {
      line.querySelector('.product-size').textContent = dimensions.map(d => d.value || '—').join(' × ') +
        ' mm' + (group.value === '1' ? '' : ' · 组 ' + (group.value || '—'));
    };
    for (const field of [...dimensions, group]) field.oninput = updateSize;
    updateSize();
  }
}

function showProductLoads(body, rows, topOffByProduct) {
  body.querySelectorAll('.product-line').forEach((line, i) => {
    const row = rows?.[i];
    const load = line.querySelector('.product-load'), detail = line.querySelector('.product-breakdown');
    load.hidden = !row;
    load.replaceChildren();
    if (row) {
      const remaining = document.createElement('span');
      remaining.className = row.left ? 'product-left' : 'product-complete';
      remaining.textContent = row.left ? `余 ${row.left} 箱` : '已装完';
      load.append(`已装 ${row.loaded}`, remaining);
    }
    const split = row && topOffByProduct
      ? `整托 ${row.loaded - topOffByProduct[i]} 箱 · 补装 ${topOffByProduct[i]} 箱` : '';
    detail.textContent = [split, row?.unloadedReason].filter(Boolean).join(' ｜ ');
    detail.hidden = !detail.textContent;
  });
}
