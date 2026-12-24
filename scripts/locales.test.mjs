import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const labels = JSON.parse(read('client/src/i18n/labels.json'));
const context = { window: {} };
for (const file of ['cargo/assets/messages.js', 'client/public/releases/messages.js']) {
  vm.runInNewContext(read(file), context);
}
const { cargoMessages, releaseMessages } = context.window;

test('每条文案覆盖七种外语，日语以外不含汉字，变量与原文一致', () => {
  const variables = s => (s.match(/\{\w+\}/g) || []).sort();
  for (const dict of [labels, cargoMessages, releaseMessages]) {
    for (const [key, values] of Object.entries(dict)) {
      assert.equal(values.length, 7, key);
      values.forEach((value, i) => {
        assert.ok(value.trim(), key);
        if (i !== 4) assert.doesNotMatch(value, /\p{Script=Han}/u, key);
        assert.deepEqual(variables(value), variables(key), key);
      });
    }
  }
  assert.deepEqual([...labels['发布日志']], [...cargoMessages['发布日志']]);
  assert.deepEqual([...labels['发布日志']], [...releaseMessages['发布日志']]);
});

test('零件云图界面文案和新增加的中文翻译键必须收录', () => {
  const zh = read('client/src/i18n/index.tsx').split('const zh: Dictionary = {')[1].split('};')[0];
  const check = text => {
    if (/\p{Script=Han}/u.test(text)) assert.ok(Object.hasOwn(labels, text.trim().replace(/\s+/g, ' ')), text);
  };
  for (const [, text] of zh.matchAll(/:\s*("(?:[^"\\]|\\.)*")/g)) check(JSON.parse(text));
  for (const dir of ['client/src/pages', 'client/src/components']) {
    for (const file of readdirSync(new URL('../' + dir, import.meta.url)).filter(f => f.endsWith('.tsx'))) {
      for (const [, text] of read(dir + '/' + file).matchAll(/\bui\(("(?:[^"\\]|\\.)*")\)/g)) check(JSON.parse(text));
    }
  }
});

test('装柜结果、校验提示和外部产品名称分开处理', () => {
  const window = { cargoMessages, openItLocale: { language: 'en', index: 0 }, cargoProductText: () => ['产品甲', '订单'] };
  vm.runInNewContext(read('cargo/assets/locale.js'), {
    window, document: { querySelector: () => ({ nodeType: 9 }) },
    Node: { TEXT_NODE: 3, ELEMENT_NODE: 1 }, MutationObserver: class { observe() {} }
  });
  assert.equal(window.cargoText('产品甲 · 12 箱'), '产品甲 · 12 boxes');
  assert.equal(window.cargoText('订单'), '订单');
  assert.equal(window.cargoText(12), 12);
  assert.doesNotMatch(window.cargoText('请先确认柜门净高、进叉余量和承重。'), /\p{Script=Han}/u);
  window.openItLocale.index = -1;
  assert.equal(window.cargoText('使用柜数'), '使用柜数');
});
