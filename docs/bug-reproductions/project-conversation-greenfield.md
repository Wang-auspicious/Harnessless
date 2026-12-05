# 项目接入、对话管理与首次需求派发

| Issue | 操作 | 验收条件 |
| --- | --- | --- |
| [#68](https://github.com/Wang-auspicious/Harnessless/issues/68) | 在侧栏管理项目或对话，在聊天标题菜单选择“重命名” | 名称保存到 SQLite，重新打开界面仍可见。移除单个对话只影响选中的对话。确认移除项目后，其对话从工作区消失，磁盘目录仍可重新接入。 |
| [#69](https://github.com/Wang-auspicious/Harnessless/issues/69) | 选择一个空文件夹，包括位于另一个 Git 仓库内的空文件夹 | 会话指向所选目录，该目录有独立的初始提交。父仓库的分支和提交保持原样。 |
| [#70](https://github.com/Wang-auspicious/Harnessless/issues/70) | 在没有规格的新项目中提出“我想要做一个校园点餐系统”，主管未指定 Bot、线程类型和目标文件 | 默认派发进入需求规划，给规划 Bot 的任务包含需求范围、验收标准与文件规划。显式派发的工程写任务继续校验文件授权。 |

空目录与首次派发的回归入口是 `tests/unit/empty-repo-scaffold-and-stage-routing.verify.ts`。调度回归使用固定的模型决策驱动真实的主管、工具处理器和临时数据库。界面验收使用隔离 SQLite 副本与真实 Electron，覆盖重命名、确认移除、重新接入以及页面重新加载。
