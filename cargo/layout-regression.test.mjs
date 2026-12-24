import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";

const html = fs.readFileSync(new URL("./index.html", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("./assets/workbench.css", import.meta.url), "utf8");

function loadPanelHelpers() {
  const start = html.indexOf("const cargoPanelLimits=");
  const end = html.indexOf("const workspace=", start);
  assert.ok(start >= 0 && end > start, "panel sizing helpers must exist");
  const context = {};
  vm.createContext(context);
  vm.runInContext(
    `${html.slice(start, end)};globalThis.panel={limits:cargoPanelLimits,clamp:clampCargoPanelLeft,ratio:cargoPanelRatio}`,
    context
  );
  return context.panel;
}

test("desktop panel sizing keeps both panes above their minimum widths", () => {
  const { limits, clamp } = loadPanelHelpers();
  const workspaceWidth = 1432;
  assert.equal(clamp(workspaceWidth, 0), limits.left);
  assert.equal(
    clamp(workspaceWidth, workspaceWidth),
    workspaceWidth - limits.right - limits.splitter
  );
  assert.equal(
    clamp(limits.left + limits.right + limits.splitter, workspaceWidth),
    limits.left,
    "the smallest resizable workspace must preserve both minimums"
  );
});

test("新工作台默认以 32% 显示产品栏，分隔条偏好只保存在本机", () => {
  const { limits, ratio } = loadPanelHelpers();
  const workspaceWidth = 1432;
  const left = workspaceWidth * limits.defaultRatio;
  assert.equal(limits.defaultRatio, 0.32);
  assert.equal(ratio(workspaceWidth, left), 0.32);
  assert.match(html, /cargo\.workspace\.leftRatio\.v3/);
  const snapshotFunction = html.slice(
    html.indexOf("function cargoSnapshotFromForm"),
    html.indexOf(
      "function showCargoSnapshotLink",
      html.indexOf("function cargoSnapshotFromForm")
    )
  );
  assert.doesNotMatch(snapshotFunction, /cargoPanelStorageKey|leftRatio/);
});

test("the planner uses the viewport width and keeps loading details in the input pane", () => {
  assert.match(css, /\.main\{width:100%;max-width:none;margin:0;/);
  const inputStart = html.indexOf('<section class="stack" id="cargoInputsStack">');
  const splitter = html.indexOf('id="workspaceSplitter"');
  const details = html.indexOf('id="productBody"');
  const preview = html.indexOf('<section class="stack" id="cargoPreviewStack">');
  assert.ok(inputStart >= 0 && details > inputStart && details < splitter);
  assert.ok(preview > splitter);
  assert.match(html,/showProductLoads\(body,rows,solverResult\.metrics\.topOffByProduct\)/);
  assert.doesNotMatch(html, /resultList|cargo-load-details/);
});

test("the splitter exposes pointer and keyboard accessible separator semantics", () => {
  assert.match(
    html,
    /id="workspaceSplitter"[^>]*role="separator"[^>]*aria-orientation="vertical"/
  );
  assert.match(html, /workspaceSplitter\.addEventListener\('pointerdown'/);
  assert.match(html, /workspaceSplitter\.addEventListener\('keydown'/);
  assert.match(html, /workspaceSplitter\.addEventListener\('dblclick'/);
});

test("首次只展示总览，专业条件与作业内容按需展开", () => {
  assert.deepEqual([...html.matchAll(/<button [^>]*data-tab="(\w+)"/g)].map(m => m[1]), ["overview","compare","steps"]);
  for (const id of ["guidePage","stepControls","comparisonPage"]) assert.ok(html.includes('id="'+id+'" hidden'));
  assert.match(html, /<details class="full" id="advanced">/);
  for (const id of ["shareBtn","exportBtn","printBtn"]) assert.ok(html.includes('id="'+id+'" disabled'));
  assert.match(html, /<script src="\/cargo\/assets\/product-list.js/);
  assert.match(css, /\.is-resizable \.editor\{[^}]*overflow:auto/);
});

test("分享、导出、作业指导只能使用当前有效结果，切回总览还原完整图", () => {
  const fields = new Map();
  function cargoEl(id) {
    if (!fields.has(id)) fields.set(id, {querySelector: () => true});
    return fields.get(id);
  }
  let restored = 0;
  cargoEl("showFullPlan").click = () => restored++;
  const workspace = {dataset: {page: "steps"}};
  const context = {
    cargoEl, workspace, mode:"pallet", selectGuide: true, clearComparisons: null,
    stepPanel: {classList:{contains:()=>false}},
    document: {querySelectorAll:()=>[]},
    window: {cargoViewer:{highlightPallet:id=>assert.equal(id,null)}}
  };
  const start=html.indexOf("function enableActions()");
  const end=html.indexOf("for(const button of document.querySelectorAll('[data-tab]')",start);
  const {enableActions,setPage}=vm.runInNewContext(html.slice(start,end)+";({enableActions,setPage})",context);
  const buttons=["exportBtn","shareBtn","printBtn","stepsTab","compareTab"];
  enableActions();
  assert.ok(buttons.every(id=>cargoEl(id).disabled));
  context.window.latestCargoResult={audit:{valid:true}};
  enableActions();
  assert.ok(buttons.every(id=>!cargoEl(id).disabled));
  setPage("overview");
  assert.equal(restored,1);
  assert.equal(cargoEl("guidePage").hidden,true);
  assert.equal(cargoEl("overviewPage").hidden,false);
  cargoEl("shareStatus").querySelector=()=>null;
  enableActions();
  assert.ok(cargoEl("shareBtn").disabled && !cargoEl("exportBtn").disabled);
  cargoEl("solve").disabled=true;
  enableActions();
  assert.ok(buttons.every(id=>cargoEl(id).disabled));
});

test("分栏拖动以输入栏所在侧为起点，切换阿拉伯语后沿右边计算", () => {
  const workspace = { getBoundingClientRect: () => ({ left: 10, right: 1210 }) };
  const document = { documentElement: { dir: "ltr" } };
  const source = html.slice(html.indexOf("function panelWidthAt"), html.indexOf("workspaceSplitter.addEventListener('pointerdown'"));
  const widthAt = vm.runInNewContext(source + ";panelWidthAt", { workspace, document });
  assert.equal(widthAt(410), 400);
  document.documentElement.dir = "rtl";
  assert.equal(widthAt(810), 400);
});
