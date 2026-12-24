# OpenIt Deployment

This repository uses `openit` as the canonical production name.

## Production Runtime

- Domain: `openit.cc`, `www.openit.cc`
- Server: `129.121.117.208`
- SSH port: `88`
- Project directory: `/www/wwwroot/openit.cc`
- Runtime manager: PM2
- PM2 process name: `openit`
- Start file: `dist/index.js`
- Node.js: `/www/server/nodejs/v24.18.0/bin/node`
- App port: `3000`
- Health check: `https://www.openit.cc/healthz`
- Nginx proxy: `openit.cc` -> `127.0.0.1:3000`

## Historical Names

- `cloudparts`: previous project and ops script name.
- `openit_cc`: BaoTa/BT Panel project record name.

These names refer to the same application lineage. The active production process is `openit`.

Do not start the old `openit_cc` BT Panel Node project while PM2 `openit` is running. The BT record was configured with a different port and previously failed with an invalid `PORT=3001` startup invocation.

## 分产品发布日志

零件云图页脚链接到 `/releases/`，Open Cargo 页脚链接到 `/cargo/releases/`，原地址 `/cargo/#cargo-releases` 自动跳转。两页共用 `/releases/style.css`。历史基线截至 V261223.13（`faef8b6`）。新版本由 GitHub Actions 在打包前生成，无需手工编辑页面。发布前端或 Cargo 时只更新对应产品，整站发布同时更新。仅检查、未发布的主线提交和重复部署不会增加条目。

版本号按北京时间提交日和主线第一父链的当日序号计算。默认展示中文合并标题。需要分别描述同次发布的两个产品时，在合并提交正文的末尾空一行，再添加以下独立行。请仅填写可公开的中文说明。

```text
Release-Note: 零件云图：改进工程图纸预览。
Release-Note: Open Cargo：改进装柜步骤回放。
```

生成器从已上线页面读取历史提交号，按完整主线重建正文，验证顺序并转义 HTML。国际站发布成功后自动触发国内站，核对零件云图日志首条提交和 Cargo 清单提交，分别镜像两份日志。只发布一个产品时须确认另一产品的运行文件未变化。有两项变更时须在同一 main 依次发布前端和 Cargo，第二次成功后自动同步。国内站整体版本见 /cn-release.txt，零件云图版本见 /frontend-release.txt。未翻译的新日志只显示本地化版本更新提示，可在 client/public/releases/messages.js 中按中文发布正文补充七语译文。公网验收会比对日志文件，回退时日志随原代码包恢复。

## 国内站三版保留

仅适用于 openit.coriton.cn。首次经授权安装固定入口 `scripts/openit-cn.py` 后，在 main 的同一提交先执行 `promote-cn.yml`，再执行 `deploy-cn.yml`。前者使用现有国内站环境和锁，默认只启用固定摘要的策略、回读版本并预演。后者在安装前核对上次验收记录，公网验收成功且主线和在役提交仍匹配时，才记录验收并清理。仅运维变更保留产品日志。

保留当前版及前两版。首次依据已核实的生产文件树摘要导入，之后以 `/var/lib/openit-cn/accepted.json` 为准。`before-新提交` 内是上一版。先校验整条记录和目录内容，再从最旧一版开始删除。工作流摘要记录目录、数量、占用字节和保留提交。日常发布不清理失败包、链外目录及业务文件。

国内站 V261223.7（`11becbc`）因 WASM 文件头验收误判回退，已由 #49 修复。`promote-cn.yml` 的 `retire_48` 默认关闭，手动启用仅在国内站 V261223.16（`0bfecc5`）及三版验收记录和目标包摘要全部匹配时清理这一个诊断包。不会重发网站。

若国内站安装及公网验收已成功，但主线推进导致最后的保留步骤失败，可在最新主线手动触发 `deploy-cn.yml`，填写最新 `release_sha` 和原国内站 `resume_run_id`。仅接受首次运行且安装、验收成功、保留失败的记录。流程核对在役提交和服务健康后，使用原三版策略补登记，再执行正常预检和安装。没有完整验收记录时不得使用此入口。

发现异常时停止清理，核对验收记录和实际目录。仍在同一 main 时可手动重跑国内站发布，跳过同版安装并重新公网验收。回退功能走还原 PR 和同一发布流程。

## GitHub Deployment

Production releases should use the `Deploy OpenIt` GitHub Actions workflow.

Required Environment: `production-openit-cc`

Required secrets:

- `OPENIT_DEPLOY_HOST`
- `OPENIT_DEPLOY_PORT`
- `OPENIT_DEPLOY_USER`
- `OPENIT_DEPLOY_SSH_KEY`
- `OPENIT_DEPLOY_KNOWN_HOSTS`
- `OPENIT_WEB_ROOT`

The workflow requires a 40-character `release_sha`, verifies that it is the current `origin/main`, builds on GitHub, and checks main again immediately before installation and acceptance. Conversation approval can authorize a requested release where GitHub reviewer protection is unavailable; the release record must identify that approval channel without claiming that reviewer protection exists.

The current Cargo release uses the existing production root, SSH account and PM2 process. `scripts/cargo-release-install.sh` runs over SSH stdin from the reviewed GitHub revision; it does not install a permanent controller or change server permissions. Its fixed code allowlist is `dist`, `scripts`, `cargo`, and the package/lock/workspace/ecosystem/README/LICENSE/DEPLOYMENT files. It never replaces the project root, `data`, `.env`, uploads, logs, `patches` or `node_modules`.

Before changing production code, the workflow verifies the upload checksum and archive member allowlist, creates a unique backup identified by release SHA plus GitHub run ID/attempt, checks the backup archive and its checksum, and compares its contents with the live code. It captures the previous accepted SHA and hashes every backed-up code file. A failed backup is fatal.

Each fixed code unit is installed with a same-filesystem Linux `renameat2(RENAME_EXCHANGE)` operation. The script first tests Python 3's standard-library `ctypes` access to this operation against disposable staging directories and checks filesystem identity. Missing Python/libc/kernel/filesystem support stops the release before any production code changes; there is no non-atomic copy fallback. Existing deployment-directory and web-root permissions are used. This is a journaled sequence of individually atomic code-unit swaps, **not** a claim that the whole website changes atomically or without interruption. Every swap is durably journaled before execution with old/new inode identities; all units are exchanged before restarting PM2.

This release changes no dependency inputs. The installer verifies identical lock/workspace files, production dependency configuration and install hooks, and leaves the healthy installed dependencies untouched. Each patch included in the release must already exist in production as an identical regular file; missing, changed, symlinked or irregular expected patch paths stop the release before code changes. Additional historical production-only patches are left untouched. The `patches` directory is neither exchanged nor removed during installation or recovery. A future dependency change requires a separately reviewed staged dependency/rollback procedure; it must not silently bypass this check or install into the live `node_modules`.

The artifact includes `cargo/release.json` with the exact revision and SHA-256 hashes of the Cargo index, viewer assets and every solver module, including worker/client/export modules. Acceptance checks local application `/healthz`, both public HTTPS domains (allowing canonical redirects only between those domains), the actual `/cargo/` entry, the manifest, and every listed runtime asset. Only after all downloaded assets match the GitHub artifact does it execute the downloaded modules in an isolated runner temporary directory to verify the six-carton single-container zero-gap example, a plan above 600 cartons with matching scene data, and 11 cartons on one pallet at 1794 mm total height. These acceptance requests only read production; they do not create snapshots or business records.

Only after public acceptance succeeds does a final local hash/health check atomically replace `.deploy-sha`. Installation errors automatically reverse completed exchanges. The workflow also invokes that recovery path if public acceptance or finalization fails. Recovery identifies each completed swap from its inode journal, reverses it in order, verifies the old code hashes, restarts the same PM2 process, checks local health and restores the previous accepted marker. The failed deployment remains failed even if recovery succeeds. Recovery errors retain evidence and require investigation; no new accepted SHA is recorded. Planned rollback after a successful release still uses a reviewed revert PR against current main and this same workflow.

After an accepted release, the workflow removes that run's exact uploaded package, checksum and archive-inspection sidecars. It then retains the three most recent accepted release transactions: the active version and two verified rollback versions. Older accepted backup directories and their matching staged-release directories are removed only after the current `.deploy-sha` and current `accepted` marker agree. Directory names must match the fixed `<40-character-sha>-<run-id>-<attempt>` format, and symlinked or irregular paths stop cleanup rather than broadening its scope. Failed, interrupted or unaccepted run directories remain available for diagnosis and are not counted as accepted versions. Cleanup is best-effort after finalization, so a cleanup error does not roll back an already accepted healthy release; the following inventory step exposes the retained counts and sizes. Do not apply the unrelated database backup's 14-day SQL retention to these artifacts.

## 国际站历史失败包

`openit-diagnostics.yml` 沿用国际站环境和发布锁。指定当前 main，留空摘要时只读。仅核查 V260824.1（`2f1e3d2`）、V260922.5（`975f742`）和 V261223.1（`898cbc6`）三个失败运行。按部署时的命名规则识别构建、备份、上传包及校验文件。确认恢复证据、可删除范围和摘要后，使用同一主线提交传入 `plan_sha256` 执行。不会重发网站、清理已验收事务或按时间批量清理其他目录。若文件变更或无法核实，保留并调查。

## 零件云图前端独立发布

当页面兼容在役后端时，在 GitHub Actions 的 Deploy OpenIt 选择 `frontend_only`，指定最新 main 的完整提交号，可先选 `check_only` 做只读预检。与 `cargo_only` 互斥，均不选仍执行原整站流程及 PM2 身份检查。

仅打包并原子交换 `dist/public`。不修改 `dist/index.js`、进程、Cargo、业务数据或服务端 `.deploy-sha`。核对本地哈希、两个域名的健康状态、首页、入口资源、字体、解析器、示例及 `/frontend-release.txt`。版本文件随前端切换，须同时确认该次工作流已验收并写入备份目录的 `accepted`。未通过时按原事务日志恢复前端。后续回滚已验收版本时，使用还原 PR 和同一发布选项。

三版保留策略优先保留在役后端及分别在役的前端和 Cargo 事务。国内站继续按实际 Cargo 版本判断同步，单独发布国际站前端不会覆盖国内站。

## Cargo 独立发布

当装柜页面和求解器兼容在役快照接口时，可在同一个工作流选择 `cargo_only`。仍须核对最新主线提交、完整构建、检查备份、两个域名的文件哈希和求解行为。上传范围仅含 `cargo/index.html`、`cargo/releases/index.html`、`cargo/assets`、`cargo/solver`、生成的 `cargo/release.json` 和只在暂存区执行的校验脚本。生产只交换 `cargo` 目录，失败时只恢复该目录。全站服务、进程管理器及 `.deploy-sha` 均不改动。

以 `cargo/release.json` 的提交号和对应发布事务的 `accepted` 标记共同确认 Cargo 版本。独立发布记录对应的全站提交和前一版 Cargo 提交。清理沿用三版上限，保留本次已验收事务、在役全站版本和最近的其他已验收事务。失败或中断的记录继续保留供排查。

旧版快照接口不识别新增托盘优化目标。页面将非默认设置编码为 `result.search.strategy` 的版本化后缀，复算前校验并还原，网址保持单一 `s` 短码。新增后端校验须随全站发行，独立发布不包含后端改动。

## Read-only preflight

The deployment workflow checks the accepted local manifest, restored file inventory for interrupted exchanges against the same base, and local OpenIt health before upload. Full-site releases additionally require matching PM2 ownership of the listener. Set `check_only` to run these checks without uploading, installing, marking a release, restarting or cleaning production. An unrecognized process manager blocks full-site releases. Do not assume that PM2 is running or start a second copy of the server.

## Manual Restart

Manual commands are for emergency recovery or bootstrap only. Run them from the project directory:

```bash
cd /www/wwwroot/openit.cc
pnpm install
pnpm build
/www/server/nodejs/v24.18.0/bin/pm2 restart openit --update-env
/www/server/nodejs/v24.18.0/bin/pm2 save
curl -fsS https://www.openit.cc/healthz
```

The health check should return:

```json
{"ok":true,"service":"openit"}
```

## Ops Scripts

The scripts in `scripts/ops/` use the `openit` name and the `/www/wwwroot/openit.cc` path by default:

- `install-openit-ops.sh`
- `openit-healthcheck.sh`
- `openit-backup-db.sh`
- `openit-disk-monitor.sh`
- `openit-logrotate.conf`
