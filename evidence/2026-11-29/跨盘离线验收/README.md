# Windows 跨盘离线验收

限定修改的 Bot 和真实 WBS 验收使用同一个子进程 runner。Windows 原工程和验收检出实际跨卷时，runner 才检查登记命令中的直接 pnpm 离线安装。它在原工程查询 pnpm 的有效 store，再用相同 pnpm 启动器在临时检出中核对该 store。确认后，只给离线安装子进程设置 `npm_config_store_dir`。后续测试段仍使用自己的环境。

登记的命令、参数、锁文件和用户配置均保持原样。显式 CLI、环境或临时检出里的 store 配置优先。仓内相对缓存继续按安装所在目录解析。无法确认有效缓存时，照常运行原命令并报告真实退出结果。同卷、非 pnpm 命令以及未明确启用离线的安装不会进行缓存查询。

## 真实跨盘夹具

在 D: 创建临时 Git 工程及专用 store。通过本机临时回环 registry 预热一个自制依赖，然后关闭 registry。两次都用真实 C: 临时工作树跑同一条命令。

| 条件 | 实际观察 |
| --- | --- |
| 冷缓存，没有继承 | `ERR_PNPM_NO_OFFLINE_TARBALL`，后续验收脚本未启动 |
| 继承原工程的 D: store | 原命令退出 0，读取原缓存依赖，后续验收脚本打印 `cache-gate-passed` |
| 显式指定 C: 冷缓存 | 保留显式 CLI 或检出配置，按其实际结果失败 |
| 原工程使用仓内相对缓存 | 没有在原工程创建缓存目录 |
| 检出与原工程同卷，或命令在线、非安装、非 pnpm | 未查询 store |

同时核对了原工程锁文件和配置的字节、候选被跟踪文件及后续验证进程环境。复跑命令为 `node --experimental-strip-types --test verify/pnpm-cross-volume.verify.ts`。

JSONCrack 已归档的独立对照使用同一原提案和原命令，D: 缓存传给 C: 验证进程后达到 83/83。这一组最小夹具单独验证产品中的缓存继承，使用真实 JSONCrack 的补充实验见下文。[JSONCrack 83/83 回执](../三仓中文首问复测/jsoncrack-离线缓存卷对照.json)

## Electron 宿主进程

用 Electron 44.11.1 发行二进制安装临时 `resources/app`，确认 `isPackaged=true`。应用内调用产品 runner。旧代码调用 pnpm.cmd 时重启了同一个应用二进制，夹具单实例锁令子进程以 47 退出，stdout 为空。改用独立 Node 宿主后，pnpm 退出 0 并打印 `10.31.0`，npm 退出 0 并打印 `11.8.0`，两者均未超时。WBS 示例的 `node --test` 和本机 CLI 调用也共享此宿主选择。

[修复前回执](electron-before.json) · [修复后回执](electron-after.json) · [可复跑发行进程探针](electron-node-host-probe.mjs)

## 从桌面重验真实 JSONCrack 原提案

在发行模式的 Electron 44.11.1 中，应用数据位于 C 盘，真实 JSONCrack 仓库位于 D 盘。从原失败消息点“按原命令重新验证”，核对输入框后回车。83.94 秒后界面显示新候选，服务返回 201，新增一个已完成工单。原提案内容和验收命令均保持一致，新候选与独立克隆通过 80 项测试的候选具有相同的 Git 树。用户原仓仍处在干净基线。进程级审计记录了两次被模型锁挡下的 REST 路由，实际模型列表均为空。发行进程正常退出。

[发行版实测回执](发行版真实JSONCrack重验.json) · [界面里的候选差异](发行版原提案候选.png) · [独立克隆的 80 项复验](../原提案重验/真实JSONCrack原提案.json)
