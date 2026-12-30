---
id: digital-huangbinhong-prd
project: digital-huangbinhong
description: 数字黄宾虹年谱数据、知识图谱、五屏展厅及离线问答的产品需求与验收契约
type: prd
version: 1.0.1
status: frozen
depends_on: [baseline-constraints, digital-huangbinhong-proposal]
updated_at: 2026-12-22T23:58:53.946Z
---

# 数字黄宾虹产品需求

## 一、产品边界与证据

[user_fact] 读者可以从年份、城市、人物或作品进入黄宾虹年谱，查阅对应原文，通过本地问答追查证据。原始年谱是唯一史料主源，外部画史综述单独标注。

[user_fact] EV-1 至 EV-5 记录的初始仓库只有 `raw_data/` 顶层目录，未发现源码根目录、工程脚本、既有规格或测试文件。分支为 `main`，当时工作区干净。上游依据为本次提供的 `proposal.md` 和工程约束。没有可引用的实现行号或已注册通过结果。

[assumption] 年谱分页、人物归并、迁居日期、作品归属、图像供给及运行环境均待实测。展示数量是硬性验收值，非年谱实测。数据守恒与各数量独立判定，任一不等即 `failed`，报告差异，禁止补造或删减凑数。年度覆盖、年龄和生平跨度分别计算。

## 二、产品条款与验收映射

以下采用 EARS 条款。每行的 P 编号对应同号注册需求，AC 编号对应后续可执行检查。责任角色负责落实该条款。检查输入、边界及各项独立断言以文末同号来源索引为准。

|需求与条款|EARS|责任角色|检查及输入 → 断言|
|---|---|---|---|
|REQ-01 P-01|系统 SHALL 交付可从展示追溯至史料的完整数字黄宾虹系统。|项目负责人|AC-01：交付清单 → 数据、图谱、展厅、问答与验收证据齐备。|
|REQ-02 P-02|系统 SHALL 以指定年谱为唯一主源组织研究与展示。|规格负责人|AC-02：主源登记和事件出处 → 主源唯一，综述可区分。|
|REQ-03 P-03|当加载史料或视觉资源时，系统 SHALL 使用规定输入与本地资源清单。|数据与资源负责人|AC-03：原始文档、页面引用及资产清单 → 文件存在、路径合规。|
|REQ-04 P-04|当阶段条件满足时，团队 MUST 按规定顺序推进，正式前端须等待用户明确确认原型。|项目负责人|AC-04：规格、检查点、独立核验和确认记录 → 阶段顺序正确。|
|REQ-05 P-05|数据管线 SHALL 统一处理文本编码并保留可回查的中间产物。|数据负责人|AC-05：管线脚本及生成文本 → 编码扫描与产物清单一致。|
|REQ-06 P-06|当解析原文时，系统 SHALL 保留分页、编年和日期精度，隔离身后补遗。|文本工程负责人|AC-06：原段、页界、粘连年头、模糊日期和补记 → 回查原段、年份不倒退。|
|REQ-07 P-07|当判定正文来源时，系统 SHALL 按优先级唯一归类并同步图谱。|文本工程负责人|AC-07：按语、引文、自述及来信样本 → 分类、置信度和图谱值一致。|
|REQ-08 P-08|系统 SHALL 归一人物并只将有依据的交往纳入人物画像。|人物数据负责人|AC-08：别名表、生年、研究源和交游上下文 → 唯一映射、隔离有效、统计可重算。|
|REQ-09 P-09|当识别地点时，系统 SHALL 区分居住、亲历、通信与间接提及。|地理数据负责人|AC-09：居留、出行、寄信及《黄山图》样本 → 四类语义与居所锚点正确。|
|REQ-10 P-10|系统 SHALL 按事件生成主题、创作、病历核查及叙事密度数据。|主题数据负责人|AC-10：事件表、疾病候选、动作子句和年月计数 → 主键守恒、误判排除、密度重算一致。|
|REQ-11 P-11|每条图谱关系 MUST 有合法端点、唯一关系键和可核实事件依据。|图谱负责人|AC-11：全图节点、边及语义负例 → 拓扑与关系方向正确。|
|REQ-12 P-12|展厅 SHALL 使用统一的视觉、导航和数据契约。|前端负责人|AC-12：本地入口及五屏容器 → 共享导航和跨屏状态有效。|
|REQ-13 P-13|展厅 SHALL 使用宣纸水墨视觉语言及原生图形。|视觉负责人|AC-13：计算样式、字体栈、纸纹和图形元素 → 符合色板及禁用规则。|
|REQ-14 P-14|页面收到Alt+Tab时 SHALL 循环切卷；被截用`]`。|前端负责人|AC-14：五屏hash、resize→同步、初始化、休眠、重算、单源。|
|REQ-15 P-15|各屏 SHALL 按规定版式、动画时序与输入方式响应操作。|交互负责人|AC-15：规定视口和逐屏场景 → 交互状态与布局符合索引。|
|REQ-16 P-16|卷首 SHALL 按视口宽 W（px）居中：双列基准1118=60×2+392+66+540，W≥1118原尺寸，901–1117双列内层统一 `zoom=W/1118`，逻辑尺寸不变；≤900单列，高度不足可纵向滚动。|卷首实现负责人|AC-16：1440×900、1100×800、901×800、900×800 → 逐验列数、缩放、无裁切遮挡，入口可达，点击启卷或 Enter 均进 #map。|
|REQ-17 P-17|当读者播放或接管舆图时，系统 SHALL 同步迁徙、镜头、年表和引线。|舆图实现负责人|AC-17：B03 规范城ID去重恰29，其中指定重要城恰12；普通首次播放在1865定帧3000ms；核验迁居年、时间轴、上海及黄山定位、清单和引线。|
|REQ-18 P-18|当读者探索实景或作品时，系统 SHALL 联动游踪、地点和作品查看器。|山水实现负责人|AC-18：B05 旁列与清单独立作品ID集合相等且恰212件，多图仅计一次；黄山木牌、分类及作品 → 竖线、重游、暂停和双层观览有效。|
|REQ-19 P-19|当读者选择圈层或人物时，系统 SHALL 联动双视图与深读栏。|交游实现负责人|AC-19：六圈数据、肖像卡、张善孖及流带 → 排布、聚光、数值和返回正确。|
|REQ-20 P-20|当读者调整积墨或选择变法节点时，大报 SHALL 实时更新对应图文。|笔墨实现负责人|AC-20：积墨遍数、墨阶和变法节点 → 亮度、文案、联动及桌面高度正确。|
|REQ-21 P-21|系统 SHALL 在各屏提供可离线使用的书童问答入口。|问答负责人|AC-21：离线入口与服务状态 → 检索证据、跨屏定位和降级有效。|
|REQ-22 P-22|系统 SHALL 区分拖动、开窗与跨屏跳转。书童直达优先暂停查城，旧回调不得覆盖；继续时先退出查城。|问答界面负责人|AC-22：指针位移、单击、窗口变化和会话 → 边界、历史及跳转正确；首次直达上海全史，等3100ms仍暂停，定帧未启动或消耗，继续从1865完整定帧3000ms；已有进度保留 playhead 和剩余定帧再续（已播1000ms余2000ms）。|
|REQ-23 P-23|当回答问题时，系统 SHALL 按检索证据区分年谱事实与画史综述。|检索负责人|AC-23：傅雷问句、缺证问题及相似度边界 → 召回上限、引证和缺证说明正确。|
|REQ-24 P-24|当提交集成候选时，验收方 MUST 按五层标准判定并登记真实结果。|验收负责人|AC-24：注册结果集 → 覆盖、失败、缺测及物理待验状态可区分。|
|REQ-25 P-25|第一层全部细项的违约计数 MUST 严格为零。|独立数据核验人|AC-25：生成文件、主表、派生表及全图 → 逐项计算违约数。|
|REQ-26 P-26|第二层 MUST 独立交叉核验抽取结果及统计质量。|独立研究核验人|AC-26：原段、词表、固定种子样本与关系集 → 核算覆盖、误报及关系质量。|
|REQ-27 P-27|第三层 MUST 验证数据、前端及资源契约守恒。|集成核验人|AC-27：上游 JSON、外置 JS、原文行号及图片路径 → 数值相等、引用命中。|
|REQ-28 P-28|第四层 MUST 实测浏览器交互与异常。|自动化测试负责人|AC-28：双视口本地入口、问答启停；B02如实记录系统拦截与实际用键，被截且`]`成功可过，失效失败，未测待验不通过。|
|REQ-29 P-29|当任一视觉拒收条件出现时，验收方 MUST 判为不通过。|非编码作者的视觉核验人|AC-29：十个必检状态的渲染结果 → 检查边界、端点、可读性及禁用样式。|

## 三、验收示例与执行口径

- GIVEN 正文在上海创作《黄山图》，WHEN 识别地名，THEN 黄山仅计画题，不生成游历边。
- GIVEN 第一层其余断言通过，WHEN 任一细项出现一条违约，THEN 第一层失败，修复后重验受影响项。
- GIVEN 数据核验与架构设计完成，WHEN 原型已提交但用户尚未明确确认，THEN 继续修订原型，不进入正式前端编码。
- GIVEN 实测28城或190件，WHEN 执行 B03、B05，THEN 对应项 `failed`；另验长河墨点数与去重人物ID数各恰295且与真实交游人物逐一对应。
- GIVEN 问答服务停止，WHEN 再次提交傅雷问句，THEN 明确提示降级，展厅继续可用。

每个集成候选从项目目录以相对路径运行一个后台批次。浏览器场景合并为一个注册套件，用一条命令复用一个隔离无头 Chromium，直接加载实际本地入口。独立场景重置，连续步骤保留状态。禁止打开前台窗口、抢占桌面焦点、在资源管理器重开文件、使用个人浏览器配置或调用系统打印窗口。

批次结论只取注册测试结果，不另要求用户提交截图、操作日志或人工重放。仅重跑失败、缺失或失效项；缺测不算通过。第五层 MUST 在同一注册套件内生成并归档 10 个必检状态的 1440×900 真机截图及关键屏 1100×800 真机截图，在验收视图轮播中逐张核对，连同脚本日志、完整指标表写入 `evidence.md`。真实设备显示、系统级快捷键拦截等未核实的物理效果单列待验，禁止用无头预检冒充真机核验。

## 四、交付状态与未决事实

本次仅提交 `docs/changes/digital-huangbinhong/prd.md` 草案供宿主校验和原位写入。尚无宿主落盘回执，不声明已发布成功。排除其他文档改动、数据解析、原型、生产实现、测试执行、提交和部署。当前无集成候选或注册测试结果，不报告通过率。

年谱实际分页、文件大小、运行依赖、图像来源及可用性、人物与作品实数、居所交界日期、引文及画论比例仍待核实。两项传统排印保留至阶段二前置原型评审定稿。规格评审、数据核验及原型明确确认均未据此视为完成。

## 五、来源与断言索引

`must` 表示必需结果，`prohibit` 表示禁止结果，`may` 表示允许的选择，`context` 保留章节和背景，`replaced` 标记已由后续决定撤销的口径。索引中的数量、样例和测量条件属于验收输入，不代表实测值。

```source-map
S1.1 context 数字黄宾虹端到端建设与验收总纲，REQ-01
S1.3 context 0. 项目目标、输入和工作方式，REQ-02
S1.5 REQ-02 must 从零建设数字黄宾虹，以黄宾虹（1865–1955）原始年谱为唯一史料主源
S1.5 REQ-01 must 集成历史文献结构化工程
S1.5 REQ-01 must 集成人物与地理知识图谱
S1.5 REQ-01 must 集成五屏宣纸水墨交互展厅
S1.5 REQ-01 must 集成离线 GraphRAG 问答助手
S1.7 context 0.1 原始输入边界，REQ-03
S1.8 REQ-03 must 使用 raw_data/黄賓虹年譜黄賓虹年譜1.doc，约 637 页繁体中文编年年谱
S1.8 REQ-03 must 核查 1865 年浙江金华出生至 1955 年杭州去世的九十一年行迹
S1.9 REQ-03 must assets/ 按古地图、青绿山水底图、人物肖像、作品缩略图、高清画作、像素小像分区
S1.9 REQ-03 must 所有页面仅使用本地相对路径
S1.9 REQ-03 must 全部资源纳入清单校验
S1.9 REQ-03 prohibit 依赖外网图床
S1.9 REQ-03 prohibit 依赖外链 CDN 字体
S1.9 REQ-03 prohibit 离线资源白块
S1.9 REQ-03 prohibit 离线破图
S1.11 context 0.2 工程推进与协作约定，REQ-04
S1.12 REQ-04 must 保留 OpenSpec 的 proposal.md、prd.md、design.md、specs/<cap>/spec.md、tasks.md、任务卡、test.md、evidence.md
S1.12 REQ-04 must 自起始阶段按文件拆分任务
S1.12 REQ-04 must 任务明确到函数
S1.12 REQ-04 must 任务明确到验证命令
S1.12 REQ-04 must 每个阶段节点留可回退检查点
S1.13 REQ-04 must 数据工程和架构完成后、生产前端编码前独立开展原型阶段
S1.13 REQ-04 must 内部讨论版式、材质、配色及核心交互
S1.13 REQ-04 must 生成可直接打开交互的 docs/changes/<change-id>/prototype/index.html
S1.13 REQ-04 must 在主对话提交原型供用户查看
S1.13 REQ-04 must 按日常对话反馈往返微调至明确确认定稿
S1.13 REQ-04 prohibit 用户明确确认定稿前编写正式前端
S1.13 REQ-04 prohibit 将原型讨论推迟至最终验收
S1.14 REQ-04 must 当前角色独立完成紧凑单模块或探索脚本并自测
S1.14 REQ-04 prohibit 为单一紧凑任务形式化拆分子代理
S1.14 REQ-04 may 仅文件作用域严格互不重叠且前置依赖就绪时并行分工
S1.14 REQ-04 must 非编码作者独立执行数据正交交叉检验
S1.14 REQ-04 must 非编码作者独立执行最终视觉验收
S1.15 REQ-04 must 数值、人数、地名、年代、关系和画史引文 100% 回查年谱原段或标注外部画史综述
S1.15 REQ-04 must 审计报告披露未解决的脏数据
S1.15 REQ-04 must 修复发现的脏数据
S1.15 REQ-04 prohibit 伪造指标
S1.15 REQ-04 prohibit 跳过失败检查
S1.17 context 第 0 章与第 1 章分隔
S1.19 context 1. 从 .doc 到结构化资产及知识图谱的数据工程，REQ-05
S1.21 REQ-05 must 清洗、抽取、图谱构建、审计脚本统一使用 Python
S1.21 REQ-05 must 全管线以无 BOM UTF-8 读写
S1.21 REQ-05 must 外部导出文件读取用 utf-8-sig 容错
S1.21 REQ-05 prohibit 写盘带 BOM
S1.21 REQ-05 prohibit 引入连续 ?? 乱码
S1.21 REQ-05 prohibit 引入 \ufffd 替换字符
S1.23 context 1.1 原始 .doc 文本化、页码锚点与年份切分，REQ-06
S1.24 REQ-06 must 1. 使用本机 Word COM 或等价 .doc 解析管线逐段取得精确页码
S1.24 REQ-06 must 按 <page>\t<raw_para> TSV 输出 data/paras_with_pages.txt
S1.24 REQ-06 must 输出页码字符偏移表 data/page_boundaries.json
S1.25 REQ-06 must 2. 使用 OpenCC t2s 逐段繁转简，允许 S1.307 的等价转换选择
S1.25 REQ-06 must 跨页插入 [P_<page>] 锚点
S1.25 REQ-06 must 生成约 600+ 页锚点的全文溯源基线 data/huangbinhong_simplified.txt
S1.26 REQ-06 must 3. 切分事件并输出 data/hbh_events_raw.json
S1.27 REQ-06 must 只保留 1865–1955 正文编年
S1.27 REQ-06 prohibit 将 1865 年前序言纳入正文事件
S1.27 REQ-06 prohibit 将世系表纳入正文事件
S1.27 REQ-06 must 保留剔除部分的页码索引
S1.28 REQ-06 must 年头严格行首匹配 ^公元\s*(\d{4})\s*年
S1.28 REQ-06 must 年头行长 ≤ 60 字
S1.28 REQ-06 prohibit 年头包含冒号引文正文
S1.28 REQ-06 must 校验年份单调非降
S1.28 REQ-06 prohibit 正文追述公元1911年导致当前年份从 1912 回跳 1911
S1.28 REQ-06 prohibit Word 页眉串联混入正文
S1.28 REQ-06 prohibit 年头与存考：粘连吞掉正文史料
S1.28 REQ-06 must 粘连时自动拆离年头和正文
S1.29 REQ-06 must 解析阿拉伯数字月日
S1.29 REQ-06 must 解析中文一至十二月及初一至三十一，含二十一~二十九、三十一、廿、卅、闰X月
S1.29 REQ-06 must 日期按原精度规范为 YYYY、YYYY-MM 或 YYYY-MM-DD
S1.29 REQ-06 must 春、夏、秋、冬、是年、六七月间等不精确表达保留原词且日期退回 YYYY
S1.30 REQ-06 must 以 1955-03-25 为卒日分界，晚于该日的悼念、后记及早年事件补记标记 posthumous_or_addendum: true
S1.30 REQ-06 must 将 1955-09-15 补记 1948 年登永年轮作为补遗判别样例
S1.30 REQ-06 prohibit 身后补遗混入生平轨迹统计
S1.32 context 1.2 四层来源切分 data/hbh_source_layer.json，REQ-07
S1.33 REQ-07 must 正文事件按五级优先级短路匹配唯一 source_type
S1.33 REQ-07 must 每条来源记录包含 confidence
S1.33 REQ-07 must data/hbh_source_layer.json 与 nodes.events[].source_type 100% 同步
S1.34 REQ-07 must 1. 编者按语 conf=0.95，行首规则 ^(按[：:]|存考[：:]|附记[：:]|拙文|赘语|赘言|王谱|汪谱|赵谱|陈谱|黄警吾|笔者[：:曾随]|又[：:][「“])
S1.35 REQ-07 must 2. 引用文献 conf=0.90，行首规则 ^(录自|摘自|引自|据《|见《|参见《|又《|\[\d+\]|《[^》]{1,20}》[：:][「“])
S1.36 REQ-07 must 3. HBH自撰 conf=0.90，仅认行首强信号自题、《自撰年谱》、《九十杂述》、《八十自述》、《八十感言》、^余[年月近曾…]、^黄宾虹[书曰]
S1.36 REQ-07 must 前 8 字谦称信号限仆、鄙人、贱目、拙笔
S1.36 REQ-07 must 与XX书：在前 50 字含余、仆、鄙、吾时认作强自撰信号
S1.36 REQ-07 prohibit 全文裸搜谱主误收他人信件
S1.37 REQ-07 must 4. 来信行首匹配 ^([一-鿿]{2,5})([书函笺])[：:]
S1.37 REQ-07 must 来信署名黄宾虹本人或与XX书：且前 150 字含第一人称强信号时归 HBH自撰 conf=0.85
S1.37 REQ-07 must 其余来信降级为他人记述 conf=0.60–0.85
S1.38 REQ-07 must 5. 未命中前项的事件归他人记述 conf=0.60
S1.40 context 1.3 人物归一、研究源隔离和 11 类交游，alias_map.json、hbh_persons.json、hbh_interactions.json，REQ-08
S1.41 REQ-08 must 1. 构建零碰撞 alias_map.json
S1.42 REQ-08 must 扫描正文 ([一-鿿]{2,4})（(\d{4})[—–\-~～至到](\d{4})） 提取生卒年人物
S1.42 REQ-08 must 生年满足 1750 ≤ b ≤ 1950
S1.42 REQ-08 must 卒年满足 b < d < b + 110
S1.42 REQ-08 prohibit 非法前缀进入人名
S1.42 REQ-08 prohibit 非人名字符进入人名
S1.42 REQ-08 must 合并手工字号别称和 21 个谱主别名
S1.43 REQ-08 must 构建时全局校验每个 alias token 唯一对应一个 standard_name
S1.43 REQ-08 must 合并曾熙/曾农髯、宣哲/宣古愚、朱砚英/朱砚因等同人异名
S1.43 REQ-08 prohibit 重复键静默覆盖造成陈三立等人字号丢失
S1.44 REQ-08 must 2. 按别名长度降序非重叠匹配
S1.44 REQ-08 prohibit 无约束自由分词生成非人物噪声词
S1.45 context 3. 交游三重净化滤网
S1.46 REQ-08 must event_year < person_birth_year - 2 时识别为追述或跨代引文
S1.46 REQ-08 prohibit 生年倒挂记录进入真实交游
S1.47 REQ-08 must hbh_persons.json 将王伯敏、黄警吾、汪世清、王中秀、卞孝萱、石谷风等后世学者及编纂者标记 category=研究源
S1.47 REQ-08 must 研究源设置 is_scholar_source=true
S1.47 REQ-08 prohibit 研究源进入 long_companion
S1.47 REQ-08 prohibit 研究源进入 hbh_interactions.json，目标 0 条
S1.47 REQ-08 prohibit 研究源进入社交图谱边，目标 0 条
S1.48 REQ-08 must 维护古代书画家、文人、泛称及六十干支黑名单
S1.48 REQ-08 prohibit 人物 ±50 字仅有倣/仿/临/摹/师法/笔意/宗法且无致/寄/赠/访/晤/偕/同/会的风格引用进入交游
S1.49 context 4. 11 类交游分类与人物画像
S1.50 REQ-08 must 使用人物全部别名 ±100 字窗口依特异性顺序分 11 类：作画赠予、合作、通信、题跋鉴赏、见面会谈、师生、同游、引荐、来访、收藏交易、其他
S1.50 REQ-08 must 其他交游占比 ≤ 15%
S1.51 REQ-08 must 逐人计算 first_mention、last_mention、total_mentions、peakYear、byYear、typeCounts
S1.51 REQ-08 must long_companion 同时满足跨度 ≥ 40 年、提及 ≥ 5 次、非研究源
S1.51 REQ-08 must cross_circle 反映艺术与政商/社团跨圈交游
S1.51 REQ-08 must 计算 6 大圈层归属：书画同道、金石考古、诗文师友、出版传媒、教育弟子、政商护持
S1.53 context 1.4 地理四分、名胜防误判与居所锚点，hbh_locations.json、hbh_residences.json，REQ-09
S1.54 REQ-09 must 1. 建立含古今旧称及经纬度的地理词典，中国境内 18 ≤ lat ≤ 53，73 ≤ lng ≤ 135
S1.54 REQ-09 must 归并北平→北京、西湖→杭州、徽州/潭渡→歙县、金陵/栖霞山→南京、汉口/武昌→武汉、广东→广州、泰安→泰山、福建→福州
S1.54 REQ-09 must 沪/杭/苏/穗仅在 ±6 字内有明确移动或居留动词时生效
S1.54 REQ-09 prohibit 用单字宁匹配地名
S1.54 REQ-09 prohibit 用单字闽匹配地名
S1.55 REQ-09 must 2. hbh_locations.json 严格区分四类地理语义
S1.56 REQ-09 must 居住须命中寓/居/迁居/定居/卜居/移家等居留语义
S1.56 REQ-09 prohibit 12 处 SCENIC_ONLY 黄山、泰山、峨眉山、青城山、九华山、南岳、武夷山、雁荡山、漓江、嘉陵江、富春江、天台山等判作居住
S1.56 REQ-09 must 上述名胜的居留候选强制按游历处理
S1.57 REQ-09 must 实际游历须在非书画题名语境且地名 ±35 字内有赴/至/到/抵/往/游/登/访/过/路经/道经/下榻/写生/展/任教等亲历动作
S1.57 REQ-09 prohibit 黄山派触发游历
S1.57 REQ-09 prohibit 扬州八怪等画派名触发游历
S1.57 REQ-09 prohibit 北京时期等时期名触发游历
S1.57 REQ-09 prohibit 他人主语句触发谱主游历
S1.57 REQ-09 prohibit 转寄句触发游历
S1.57 REQ-09 prohibit 来友句触发游历
S1.58 REQ-09 must 寄信或函电去向词命中时归通信去向
S1.59 REQ-09 must 《……图/册/记》题名地名单独归画题/间接提及
S1.59 REQ-09 must 纯画论引述地名单独归画题/间接提及
S1.59 REQ-09 prohibit 画题默认回退为实际游历，包括身在上海画《黄山图》推断到访黄山
S1.59 REQ-09 prohibit 纯画论引述默认回退为实际游历
S1.60 REQ-09 must 3. hbh_residences.json 保留四大定居期：歙县/金华 1865–1907、上海 1907–1937、北平 1937–1948、杭州 1948–1955
S1.60 REQ-09 prohibit 定居时段重叠
S1.60 REQ-09 must 支撑四段迁居主线和 91 年每日/每年定居锚点
S1.62 context 1.5 主题、创作、病历及密度，hbh_topics.json、hbh_creations.json、hbh_density.json，REQ-10
S1.63 context 1. 主题分类精度
S1.64 REQ-10 must 覆盖 15 个具体主题：创作、画论笔墨、通信往来、展览社集、出版编辑、教学育人、收藏鉴定、金石篆刻、革命政治、旅行写生、诗文唱和、佛禅意境、寿辰贺画、赈灾义卖、疾病健康，另设其他兜底
S1.64 REQ-10 must hbh_topics.json 与 hbh_events_raw.json 事件 1:1 对齐
S1.64 REQ-10 prohibit 具体主题与其他并存
S1.65 context 主题定向误判排除规则
S1.66 REQ-10 prohibit 单独民国二字因纪年触发革命政治
S1.66 REQ-10 prohibit 单独民国二字因书名触发革命政治
S1.67 REQ-10 prohibit 学校单词触发教学育人
S1.67 REQ-10 prohibit 学堂单词触发教学育人
S1.67 REQ-10 prohibit 学院单词触发教学育人
S1.67 REQ-10 prohibit 学生单词触发教学育人
S1.67 REQ-10 must 教学育人仅认执教/授徒/受业动作
S1.68 REQ-10 must 通信往来的函须带 [致寄复奉去来接] 前缀
S1.68 REQ-10 prohibit 石函触发通信
S1.68 REQ-10 prohibit 百函触发通信
S1.68 REQ-10 prohibit 函谷触发通信
S1.69 REQ-10 must 展览社集确认谱主本人或关键直系亲属主语
S1.69 REQ-10 must 疾病健康确认谱主本人或关键直系亲属主语
S1.69 REQ-10 prohibit 他人生病混入谱主病历
S1.69 REQ-10 prohibit 他人病逝悼念混入谱主病历
S1.69 REQ-10 must 全量导出疾病健康候选
S1.69 REQ-10 must 全量核查疾病健康候选并锁定准确结果
S1.70 REQ-10 must 2. 生成创作记录 hbh_creations.json
S1.71 REQ-10 must 6 类创作：作画、著述、题跋、篆刻、出版、书法
S1.71 REQ-10 must 6 类题材：山水、花鸟、人物、书法、篆刻、其他
S1.72 REQ-10 must 《([^》]{2,40})》就近绑定动作子句
S1.72 REQ-10 prohibit 非谱主作品的年谱进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的传记进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的日记进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的全集进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的选集进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的文集进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的词典进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的杂志进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的报进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的刊进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的丛书进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的汇编进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的地方志进入创作记录
S1.72 REQ-10 prohibit 非谱主作品的县志进入创作记录
S1.73 REQ-10 must 3. hbh_density.json 覆盖 1865–1955，按年与按月统计事件数
S1.73 REQ-10 must 按年与按月统计字数
S1.73 REQ-10 must 1907 年后用 5 年滑窗均值检测沉默期，事件数 < 基线 40% 且字数 < 800 字，参考 1938–1939 抗战初期
S1.75 context 1.6 知识图谱构建和拓扑零违约，data/hbh_knowledge_graph.json，REQ-11
S1.76 REQ-11 must 图谱包含 6 类节点 events、persons、places、artworks、concepts、organizations
S1.76 REQ-11 must concepts 覆盖 7 墨法、9 笔法、20 画学核心概念、5 情感维度
S1.77 REQ-11 must 建立 9 类有向边 CREATED、MENTIONS_CONCEPT、WROTE_TO、TRAVELED_TO、INVOLVES_ORG、EXHIBITED_AT、GIFTED_ARTWORK、MOURNED、TAUGHT
S1.77 REQ-11 must 每条边统一为 { id, source, target, type, year, event_id, properties }
S1.78 context 拓扑及语义零容忍约束
S1.79 REQ-11 prohibit 1. 情感边裸匹配高噪单字冷
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字守
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字寂
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字甘
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字孤
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字难
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字急
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字困
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字感
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字谢
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字恩
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字思
S1.79 REQ-11 prohibit 情感边裸匹配高噪单字念
S1.79 REQ-11 prohibit 情感边裸匹配快等高噪单字
S1.79 REQ-11 must 情感 MENTIONS_CONCEPT 仅挂接经确认的 HBH自撰事件
S1.80 REQ-11 must 2. TRAVELED_TO 仅来自核验过的实际游历
S1.80 REQ-11 prohibit TRAVELED_TO 引用画题提及
S1.81 REQ-11 must 3. TAUGHT 用严格黑白名单区分同辈、前辈师友与真实门生
S1.81 REQ-11 prohibit 齐白石标为弟子
S1.81 REQ-11 prohibit 王一亭标为弟子
S1.81 REQ-11 prohibit 张大千标为弟子
S1.81 REQ-11 prohibit 蔡元培标为弟子
S1.81 REQ-11 prohibit 柳亚子等同辈或前辈师友标为弟子
S1.82 REQ-11 prohibit 4. EXHIBITED_AT 将仅任审查委员者误标参展
S1.82 REQ-11 prohibit GIFTED_ARTWORK 以佚名为接收者
S1.82 REQ-11 prohibit GIFTED_ARTWORK 以未识别为接收者
S1.82 REQ-11 prohibit GIFTED_ARTWORK 以家大人为接收者
S1.82 REQ-11 prohibit 画数帧等泛称碎片作为赠画关系对象
S1.82 REQ-11 prohibit 赠编者留念等泛称碎片作为赠画关系对象
S1.83 REQ-11 must 5. (source, target, type, event_id) 全局唯一，零重复边
S1.83 REQ-11 must source 100% 存在于对应节点表，零悬空
S1.83 REQ-11 must target 100% 存在于对应节点表，零悬空
S1.83 REQ-11 must 同类边目标类型单义
S1.83 REQ-11 prohibit 空串 "" 作为端点
S1.83 REQ-11 prohibit 那些等正则截断碎片作为端点
S1.83 REQ-11 prohibit 与汪达川等正则截断碎片作为端点
S1.83 REQ-11 prohibit event_id 混入 CREATED.target
S1.83 REQ-11 must MOURNED 指向人物节点
S1.83 REQ-11 prohibit MOURNED 目标写死为逝世
S1.85 context 第 1 章与第 2 章分隔
S1.87 context 2. 全局视觉语言、架构与导航系统，REQ-12
S1.89 context 2.1 宣纸水墨美学体系，统一视觉语言并拒绝通用科技模板，REQ-13
S1.90 context 色板 Token
S1.91 REQ-13 must 主纸底 #E9DFC9 / #EFE7D8 / #E6CFAA，亮纸白 #F4F1EA
S1.91 REQ-13 must 深纸影 #D8CBAF / #D5C8AC，黑宾虹深墨框底 #23211C
S1.92 REQ-13 must 浓墨 #15120E / #1C150D / #221B12，次墨 #3A2E22 / #5A4F40，淡灰墨 #8A7757 / #8C7E68
S1.93 REQ-13 must 朱砂/赭红 #9A3B25 / #A92B22 / #9A4A2C 为唯一高饱和点睛色，用于迁居主线、印章、年份大字及重点标注
S1.93 REQ-13 must 石青 #2D6670 / #3F5E6E 用于当年往返线、笔法与金石圈
S1.93 REQ-13 must 六圈依次用赭石 #B06A3A、石青 #3F5E6E、胭脂 #9C4B43、石绿 #5E7E61、花青 #45748A、藤黄 #A0823F
S1.94 context 字体层级
S1.95 REQ-13 must 中文字体依次为 "Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif
S1.96 REQ-13 must 印章字体依次为 "KaiTi", "STKaiti", serif
S1.97 REQ-13 must 年份与统计数字依次为 Georgia, "Times New Roman", serif
S1.98 REQ-13 must 纯 CSS/SVG 用多层径向暖光及暗角渐变合成宣纸
S1.98 REQ-13 must 用 7°/95° 双向极细 repeating-linear-gradient 生成帘纹
S1.98 REQ-13 must 内联 SVG feTurbulence(type=fractalNoise, baseFrequency=0.82, numOctaves=2)，mix-blend-mode: multiply
S1.98 REQ-13 prohibit 使用外部纹理图，目标零张
S1.99 REQ-13 must 舆图轨迹、引线、河流、甘特图、桑基图、笔法示意、章法曲线及积墨画布使用原生 SVG / Canvas
S1.99 REQ-13 prohibit 引入 ECharts 默认重型主题皮肤
S1.99 REQ-13 prohibit 引入 Chart.js 默认重型主题皮肤
S1.99 REQ-13 prohibit 引入 D3 默认重型主题皮肤
S1.99 REQ-13 prohibit 科技蓝紫渐变
S1.99 REQ-13 prohibit 阴影大数字卡片
S1.99 REQ-13 prohibit 泛用模板左侧色条框
S1.101 context 2.2 五屏单页架构、单一数据来源与导航，REQ-14
S1.102 REQ-14 must 单入口 HTML 内含 5 个隔离全屏固定层，position: fixed; inset: 0
S1.102 REQ-12 must 单入口 HTML 内含 5 个隔离全屏固定层，position: fixed; inset: 0
S1.103 REQ-14 must 1. prologue 为卷首序幕
S1.104 REQ-14 must 2. map 为第一卷生命舆图，展示 1865–1955 九十年行迹
S1.105 REQ-14 must 3. atlas 为第二卷实景山水，展示名山胜水游踪及存世图像
S1.106 REQ-14 must 4. river 为第三卷交游长河，六圈长河与生命线、桑基图双向切换
S1.107 REQ-14 must 5. brush 为第四卷五笔七墨，白宾虹/黑宾虹双联信息大报
S1.108 REQ-14 must 构建脚本生成外置 JS/JSON：life_journey.js、hbh_overview_data.js、hbh_custom_labels.js、hbh_atlas_data.js、hbh_river_data.js、hbh_brush_data.js
S1.108 REQ-14 prohibit 同屏并存内联硬编码与外置两套漂移数据
S1.109 REQ-14 must 首次进入各屏才初始化并读取真实容器尺寸
S1.109 REQ-14 must 切离 map 自动挂起 requestAnimationFrame
S1.109 REQ-14 must 返回 map 恢复动画状态
S1.109 REQ-14 must 再次进入 atlas 自动重播水墨游踪
S1.109 REQ-14 must window.resize 防抖重算画布坐标、卡片槽位及跨界引线
S1.109 REQ-14 must 当前屏与 URL hash 双向同步：#prologue / #map / #atlas / #river / #brush
S1.109 REQ-12 must 当前屏与 URL hash 双向同步：#prologue / #map / #atlas / #river / #brush
S1.110 REQ-14 must 顶部自动隐藏导航胶囊使用 #hbh-nav
S1.111 REQ-14 must 顶缘 64px 热区通过 window 监听 clientY <= 64
S1.111 REQ-14 prohibit 实心热区遮挡顶部可点元素
S1.112 REQ-14 must 胶囊深褐半透明 rgba(30,22,14,.82)，backdrop-filter: blur(6px)
S1.112 REQ-14 must 左侧数字黄宾虹品牌，右侧 5 个圆角按钮，激活态 #B86D4F 赭红底白字
S1.112 REQ-14 must 首次进场滑出提示 2.2s 后收起
S1.112 REQ-14 must 悬停导航保持展开
S1.112 REQ-14 must 移出导航 2.2s 后收起
S1.112 REQ-14 must 收到Alt+Tab循环切卷
S1.114 context 第 2 章与第 3 章分隔
S1.116 context 3. 五屏逐屏视觉排版、动效时序与交互细则，REQ-15
S1.118 context 3.1 卷首序幕 #hbh-prologue，REQ-16
S1.119 REQ-16 must 全屏左右两列居中，gap: 66px; padding: 0 60px
S1.119 REQ-16 must ≤ 900px 时改为单列纵向居中
S1.119 REQ-16 must 右上 42px/44px 置旋转 2° 的 58×58px 朱砂阳文竖排浑厚华滋方印
S1.120 REQ-16 must 左列 392×524px 肖像框用暖宣纸渐变外装裱、14px 内边距、微立体阴影及内细框
S1.120 REQ-16 must 晚年肖像 object-position: center 12%，黑白微棕做旧并加柔和暗角
S1.120 REQ-16 must 框右下外缘突出 13px 的 52×64px 朱砂阴文竖排宾虹印旋转 -3deg
S1.120 REQ-16 must 框底居中 11px 图注黄宾虹晚年留影
S1.121 REQ-16 must 右列宽 540px，各层自上而下 0.05s → 0.60s 错峰上浮 22px 入场
S1.122 REQ-16 must 1. 朱砂小眉年谱数字人文 · 卷首，12.5px，字距 0.42em
S1.123 REQ-16 must 2. 88px 粗体标题，黄用朱砂红，宾虹用浓墨
S1.124 REQ-16 must 3. 一八六五 — 一九五五与浙江金华生 · 安徽歙县籍之间置 40px 朱砂渐隐细线
S1.125 REQ-16 must 4. 身份依次为山水画家、金石学者、美术史家、鉴藏家
S1.126 REQ-16 must 5. 2×2 元信息格配左 2px 朱砂竖线，含本名质字朴存、号宾虹别署予向·虹叟、画论五笔七墨、并称南黄北齐
S1.127 REQ-16 must 6. 约百字简介两端对齐，朱砂标山水画一代宗师及四卷
S1.128 REQ-16 must 7. 引文左 3px 朱砂竖线，内容为中华大地，无山不美，无水不秀。署黄宾虹
S1.129 REQ-16 must 8. 朱砂主按钮启卷　入「生命舆图」▸，旁注或移鼠标至屏幕顶端，择卷而读
S1.129 REQ-16 must 点击启卷进入第一屏
S1.129 REQ-16 must Enter 进入第一屏
S1.131 context 3.2 第一屏生命舆图 #hbh-map，全屏迁徙、变速、右侧年表与跨界引线，REQ-17
S1.132 REQ-17 must 舆图核心屏严格执行下列排版、动画速度和交互规格
S1.134 REQ-17 must 1. 古地图全屏铺底
S1.134 REQ-17 prohibit 切出白边
S1.134 REQ-17 prohibit 地图外独立标题白条
S1.135 REQ-17 must #world 为 2400×1400 固定世界画布，清光绪十八年古今地舆全图与 <svg class="map"> 同坐标铺满视口底层
S1.135 REQ-17 must 世界层允许自由平移与缩放
S1.136 REQ-17 must 底图不透明度约 0.34，sepia(.52) saturate(.58) contrast(.72) brightness(.92)，mix-blend-mode: multiply
S1.136 REQ-17 must mapW = 视口宽 - 340px，mapH = 视口高 - 92px，可视区叠极淡阅读柔罩 z-index: 7
S1.137 REQ-17 must 标题、说明、图例和印章浮于地图左上，left: 58px; top: 42px; width: 265px; z-index: 10; pointer-events: none
S1.137 REQ-17 prohibit 标题区白底卡片边框
S1.137 REQ-17 must 浅纸描边投影保证可读，小眉年谱数字人文、48px 双色黄宾虹 / 生命舆图及 1865—1955 导语
S1.137 REQ-17 must 两行实线图例分别为朱砂迁居主线走过后留痕、青线当年往返只在该年点亮
S1.137 REQ-17 must 虹字楷体朱砂线框印为 44×44px、-6deg
S1.138 REQ-17 must 右侧 340px 半透明宣纸年表栏 z-index: 25 叠于底图
S1.138 REQ-17 must 底部 92px 半透明宣纸时间轴栏 z-index: 24 叠于底图
S1.138 REQ-17 must 左缘用半透纸边与柔和阴影过渡保持通幅
S1.140 context 2. 城市节点与双轨路线
S1.141 REQ-17 must 29 个规范城市节点合并别名去重
S1.141 REQ-17 prohibit 重复渲染城市标签
S1.141 REQ-17 must 以全部历史事件数 c 定半径，c <= 0 时重要城市 6.5px、普通点 4px
S1.141 REQ-17 must c > 0 时半径 clamp(4.2 + sqrt(c) * 1.18, 5, 13.5)
S1.141 REQ-17 must 12 座重要城市京/沪/杭/金华/歙县/穗/港/桂林/宁/苏/黄山/榕使用 22px 粗体与 5px 宣纸描边
S1.141 REQ-17 must 其余 17 城用 15px、600 字重、4px 描边
S1.141 REQ-17 must 未到访城市压暗至 0.24
S1.141 REQ-17 must 当年定居城或选中查询城点亮 r + 2.5px 朱砂脉冲环
S1.142 REQ-17 must 朱砂迁居主线 4 段永久留痕，第 1 段金华→歙县 1865、宽 4px、弯度 0.18
S1.142 REQ-17 must 歙县→上海 1866–1907、宽 6px、弯度 0.18
S1.142 REQ-17 must 上海→北京 1908–1937、宽 5px、反向大弧 -0.34
S1.142 REQ-17 must 北京→杭州 1938–1948、宽 5px、弯度 0.18
S1.142 REQ-17 must SVG 使用 feTurbulence + feDisplacementMap 干笔纹理及二次贝塞尔法向偏移 q(a, b, bend)
S1.142 REQ-17 must 沿 stroke-dashoffset 推进并保留已走轨迹
S1.142 REQ-17 must 无游历静默年权重为 0，红线暂停
S1.142 REQ-17 must 有游历年份按当年次数加权推进
S1.143 context 青色当年往返线三态明暗和动点推进
S1.144 REQ-17 must 历年往返底网未来年透明度 0.025
S1.144 REQ-17 must 已过年透明度 0.18
S1.144 REQ-17 must 当年透明度 0.44，线宽 1.45px
S1.145 REQ-17 must 在途段叠加 2.55px 亮青 #2D6670 实线和 r=5px 宣纸白边动点
S1.145 REQ-17 must 每段前 16% 线性淡入，后 16% 线性淡出
S1.145 REQ-17 must 全部往返结束进入阅读停留期，淡出动点及强高亮线，保留当年青轨迹
S1.147 context 3. 动画速度与镜头跟随
S1.148 REQ-17 must 首次播放起卷 3 秒停在 1865，INTRO_HOLD_MS = 3000ms
S1.149 context 恒定像素速度、保底时长及动态阅读停留
S1.150 REQ-17 prohibit 所有年份等时跳过
S1.150 REQ-17 must 按 SVG 欧氏距离计算单程 legMs = max(1300ms, dist_px * 4.7ms)
S1.150 REQ-17 must 上海→成都/桂林等长途和江浙短途按统一像素速度，短途保底 1.3s
S1.151 REQ-17 must 年内行程结束按右栏 noteN ∈ [0, 5] 计算 readMs = 620 + noteN * 430，范围 620ms ~ 2770ms
S1.151 REQ-17 must sceneDuration = travelMs + readMs
S1.151 REQ-17 must 预计算前缀和 OFFS 支持毫秒级二分查年
S1.152 context 防晕镜头跟随
S1.153 REQ-17 must 四时期基准缩放：1865–1906 为 1.50×
S1.153 REQ-17 must 1907–1936 江南 1.48×、岭南桂林 1.18×
S1.153 REQ-17 must 1937–1947 为 1.25×
S1.153 REQ-17 must 1948–1955 为 1.44×
S1.154 REQ-17 must 换年驻留焦点 (mapW * 0.54, mapH * 0.54) 避开左上标题，620ms cubic-bezier(.25,1,.5,1) 平稳移镜
S1.154 REQ-17 must 在途焦点在起终点间线性插值
S1.154 REQ-17 must 按像素距离依次执行 dist > 520 乘 0.72、dist > 360 乘 0.82、其余乘 0.95，缩放钳位 [0.82, 1.42]
S1.154 REQ-17 must 在途 transition: none，逐帧跟随动点
S1.154 REQ-17 prohibit 缓动滞后引起画面晃动
S1.156 context 4. 暂停、时间轴跳转、缩放平移与城市全史接管
S1.157 REQ-17 must 地图右下暂停 / 继续为纯文字下划线按钮，z-index: 35
S1.157 REQ-17 must 暂停立即冻结播放和 CSS 过渡并解锁全部手动操作
S1.157 REQ-17 must 继续时退出城市查阅态并从当前 playhead 断点续播
S1.158 REQ-17 must 底部时间轴 height: 92px，含朱砂进度条及 9 个刻度 1865, 1873, 1886, 1907, 1912, 1928, 1937, 1948, 1955
S1.158 REQ-17 must 4 段时期色带依次为徽州／金华、上海、北平、杭州，当前段朱砂红
S1.158 REQ-17 must 暂停时点击时间轴任意位置实时跳转对应年份及进度
S1.158 REQ-17 must 暂停时按住拖拽时间轴任意位置实时跳转对应年份及进度
S1.158 REQ-17 may 采用年份线性映射或精确场景映射
S1.158 REQ-17 must 跳转时画面、镜头、右栏记录及跨界引线瞬时同步
S1.159 REQ-17 must 暂停时可视区滚轮以光标为中心定点缩放，范围 [0.72, 2.45]
S1.159 REQ-17 must 暂停时左键拖拽平移，四周 90px 钳位边界
S1.159 REQ-17 must 每次缩放或拖拽实时重绘全部跨界 SVG 引线，端点锁定城市圆心
S1.160 REQ-17 must 暂停时点任意城市圆点或地名即时切换右栏为 <地名>｜全部事件
S1.160 REQ-17 must 独立滚动清单按年份升序显示该城全部年谱条目
S1.160 REQ-17 prohibit 清单滚轮穿透缩放底图
S1.160 REQ-17 must 清单支持键盘上下键及翻页键滚动
S1.160 REQ-17 must 城市态清空年度引线，仅点亮选中城市脉冲环
S1.162 context 5. 右侧 340px 实时流式年表与跨界 SVG 引线
S1.163 REQ-17 must 顶部固定区右上 60px Georgia 粗体朱砂年份及定居 X｜N 岁
S1.163 REQ-17 must 下方 23px 粗体当年核心叙事句与红黑行动副标，行动/迁居/人物/创作用朱砂
S1.164 context 中部本年记录实时输出流
S1.165 REQ-17 must 每年按地（亲历）→友（非创作交游与新识）→作（创作/赠画/题跋）→世（时代大事）四类优先级合并排序，最多 5 条
S1.165 REQ-17 must 二次校验假地名和动作动词排除误报
S1.166 REQ-17 must 到达第 k 个游历地时即时浮现第 k 条记录
S1.166 REQ-17 must 停留期随时间渐次补全剩余条目
S1.166 REQ-17 prohibit 记录卡厚重白框
S1.166 REQ-17 must 卡片底细线分隔，左 28px 朱砂方标地/友/作/世配红底线、粗黑标题和精炼正文
S1.166 REQ-17 must 纵向固定 76px 步长无重叠
S1.166 REQ-17 must DOM 脏检查仅内容变化时重渲染避免闪烁
S1.166 REQ-17 must 点击任意条目打开 #detail 原文详阅浮层
S1.167 REQ-17 must 跨界 SVG #screenLines 的 z-index: 29，高于右栏 25、低于卡片 30
S1.168 REQ-17 must 每条可见记录取城市实时屏幕坐标 (pt.x, pt.y)，地连接游历目的地，友/作/世连接当年定居城
S1.168 REQ-17 must 0.8px 墨色三次贝塞尔曲线跨右栏边界指向地/友/作/世标签中线
S1.168 REQ-17 must 水平出线 C1 = (pt.x + dx*0.42, pt.y)
S1.168 REQ-17 must 水平入线 C2 = (tx - max(26, |dx|*0.30), ty)
S1.168 REQ-17 must 城市端加 r=1.7px 实心墨点
S1.170 REQ-18 must 3.3 第二屏实景山水 #hbh-atlas 以青绿山水为底图，展示 18 处木牌及水墨自绘游踪
S1.170 REQ-18 must 右侧作品旁列按真实清单核验，独立作品ID恰 212 件
S1.171 REQ-18 must 全屏左右双栏，左画区 4:3，宽 min(100vh * 1.3333, 100vw - 360px)
S1.171 REQ-18 must 青绿山水长卷铺满左区，右缘柔和宣纸渐隐
S1.171 REQ-18 must 左上 42×78px 朱砂竖印浑厚华滋、标题何处山水中，见出一个黄宾虹及百字导语
S1.171 REQ-18 must 底缘绘 1899–1953 淡墨年份刻度装饰
S1.171 REQ-18 must 右栏 ≥360px，图像旁列顶部统计实景地点数、实景山水件数、全部存世图像件数
S1.172 context 18 处实景地点木牌与竖直引线
S1.173 REQ-18 must 18 处地点为蜀游、嘉陵江、青城山、泰山、池州青玉峡、黄山、九华山、惠山、临安、新安、横槎江、金华山、雁山、武夷九曲、南岳、八桂、桂林、漓江
S1.174 REQ-18 must 每处以严格竖直细引线连接圆珠和木牌，标牌与锚点 x 坐标相同
S1.174 REQ-18 must 立体深木纹竖牌上下微木钉孔、暖米金竖排地名、左侧 13×13px 暗木山或水方印
S1.174 REQ-18 must 悬停木牌轻抬放大并置前
S1.175 REQ-18 must 点击任一木牌在地图中央触发双圈水波纹
S1.175 REQ-18 must 点击任一木牌弹出宣纸模态窗
S1.175 REQ-18 must 地点窗按年份升序展示全部画作及评述
S1.175 REQ-18 must 重点作以朱砂左条和 ★ 标识
S1.176 context 水墨游踪动画及控件
S1.177 REQ-18 must 18 处地点按首次到访年份从 1899 黄山至 1953 南岳排序
S1.177 REQ-18 must Catmull-Rom 转连续三次贝塞尔，张力 0.82
S1.177 REQ-18 must 曲线叠 SVG 宣纸渗墨滤镜及由淡入浓水墨渐变
S1.178 REQ-18 must 三层笔锋为 stroke-dashoffset 自绘淡墨主轨、总长 5.5% 浓墨领头笔锋、脉冲黑墨珠笔尖
S1.178 REQ-18 must 纯行进总时长 16.5s
S1.178 REQ-18 must 预先等分 700 点采样弧长
S1.178 REQ-18 must 每经节点触发木牌弹跳
S1.178 REQ-18 must 6 处关键转折初登黄山、溯江入蜀、青城坐雨·变法由此、渡漓写生、九曲泛舟、晚岁登衡岳各自动停顿 1.6s
S1.178 REQ-18 must 转折处锚点旁弹高对比黑字浮注，右缘自动向左翻转防出界
S1.178 REQ-18 must 走完全程 1s 后收起笔尖，保留全轨及 6 处浮注
S1.179 REQ-18 must 开窗自动暂停游踪并淡化至 opacity: 0.22
S1.179 REQ-18 must 关闭弹窗自动续播
S1.179 REQ-18 must 左下提供隐去游踪 / 显示游踪开关
S1.179 REQ-18 must 右下提供游 · 重游重播按钮
S1.179 REQ-18 must 每次从导航切回自动重游
S1.180 context 图像旁列作品瀑布流与双层观览
S1.181 REQ-18 must 题材分组为名胜斋馆、实景山水、意笔山水、花鸟画、人物画、书法、篆刻印谱、文献/记事/书论
S1.181 REQ-18 must 每组胶囊分类头可点开该类全集模态窗
S1.182 REQ-18 must grid-auto-flow: dense，常规 12 列、窄屏 8 列
S1.182 REQ-18 must 非重点作品按规则轮播横幅、方幅、竖幅及团扇圆形裁剪 border-radius: 50%
S1.182 REQ-18 must 重点作品占 6×3 格，朱红柔光框与右上 ★
S1.183 REQ-18 must 单幅缩略图打开单作宣纸详情窗并提供多图切换条
S1.183 REQ-18 must 地名或分类窗作品缩略图打开中式立轴放大框，上下木质卷轴杆、底部题名/年份/分类图注
S1.183 REQ-18 must 点击地图空白收起弹窗
S1.183 REQ-18 must 悬停右侧列表支持键盘上下键平滑滚动
S1.185 context 3.4 第三屏交游长河 #hbh-river，六圈河流与 48 人瀑布甘特、桑基图、三态深读栏，REQ-19
S1.186 REQ-19 must 左主视觉区 minmax(0,1fr)，右侧固定 366px 独立滚动深读栏
S1.186 REQ-19 must 右下胶囊切换长河与生命线双视图
S1.187 context 视图一长河全景 ThemeRiver、墨点与 12 引线人物卡
S1.188 REQ-19 must 6 圈按 insideOut 排序，大圈靠中轴、小支流居外
S1.188 REQ-19 must 河带高度按 √当年往来次数 压缩
S1.188 REQ-19 must 两轮 5 点 [1,3,5,3,1] 核平滑后沿居中对称基线堆叠
S1.188 REQ-19 must 各河带三层为矿物底色 0.95、独有 SVG 7×7 细纹及顶缘微亮边
S1.188 REQ-19 must 最厚处 ≥30px 时渲染圆点白底圈层胶囊
S1.189 REQ-19 must 全量约 295 颗人物墨点按各自 peakYear 定位于对应河带
S1.189 REQ-19 must 半径 clamp(2.7 + (√total-1)*0.27, 2.6, 6.2)
S1.189 REQ-19 must 5 轮两两排斥防重叠，纵向推力为横向 1.6 倍，尽量保留年份 x 坐标
S1.189 REQ-19 must 悬停提示人物、圈层、次数、起止年
S1.190 REQ-19 must 底部 4 段地域纪元带按徽州·金华 / 上海 / 北平 / 杭州排列
S1.190 REQ-19 must 提供 5/10 年刻度
S1.190 REQ-19 must 3 个朱红竖虚线转折锚点为 1907 迁居海上、1928 海上鼎盛、1937 困居北平
S1.191 REQ-19 must 12 位代表人物使用 12 个舞台比例安全槽位，按 12 颗墨点至 12 槽位欧氏距离贪心一对一分配
S1.191 REQ-19 prohibit 肖像卡片相互重叠
S1.191 REQ-19 must 每卡显示黑白微棕小像、姓名及一句精准评注，无图退化为大号姓氏单字
S1.191 REQ-19 must 从卡边最近点拉细直线至对应墨点并套朱砂空心环
S1.192 REQ-19 must 点击河带或图例筛选圈层，其余河带压暗至 0.24、墨点至 0.12
S1.192 REQ-19 must 点击任一墨点或卡片进入个人深读，目标点放大加粗，其余压暗至 0.12
S1.193 context 视图二交游生命线及往来形态桑基图
S1.194 REQ-19 must 上半区约 56% 高度取往来最密前 48 人
S1.194 REQ-19 must 时间瀑布甘特按初识年升序、末次年降序、总次降序排序
S1.194 REQ-19 must 每人以圈层色横条连接相识年至末次往来年，叠年度往来鼓点圆珠
S1.194 REQ-19 must 自动标注 3 枚朱砂圈号 ① 往来最密、② 相伴最久、③ 晚岁新声，靠右越界翻至左侧
S1.194 REQ-19 must 点击任一人开启聚光，该行高亮加粗，其余 47 行压暗至 0.16
S1.194 REQ-19 must 点空白恢复全景
S1.195 REQ-19 must 下半区桑基从 6 圈层连接全部往来形态，左节点标人数及总次、右节点标形态名及总次
S1.195 REQ-19 must 三次贝塞尔流带宽度严格正比于往来次数
S1.195 REQ-19 must 悬停节点高亮关联流向并提示数值
S1.195 REQ-19 must 悬停流带高亮关联流向并提示数值
S1.196 context 右侧 366px 三态联动深读栏
S1.197 REQ-19 must 全景态标题一生，画成一条河，配首字下沉导语
S1.197 REQ-19 must 2×2 四项大数展示交游人数、往来次数、春秋年数、圈层数
S1.197 REQ-19 must 往来形态词云按 √频次 线性映射 14px–36px 字号和墨色深浅
S1.197 REQ-19 must 长河之最提供三条摘要
S1.198 REQ-19 must 圈层态显示名称、人数、次数、跨度及评述
S1.198 REQ-19 must 圈层态提供前 5 往来形态横条图
S1.198 REQ-19 must 圈层态提供前 12 位核心人物可点击按钮
S1.198 REQ-19 must 圈层态提供返回全景按钮
S1.199 REQ-19 must 个人态右上 96×118px 肖像或单字占位，显示圈层、姓名、往来次数、起止年、峰年和导语
S1.199 REQ-19 must 个人态显示前 6 往来形态条形图
S1.199 REQ-19 must 个人态显示起止年逐年直方图 sparkline
S1.199 REQ-19 must 显示人物逸闻与配图，无手写传记时按真实圈层、年份、形态、峰年纪元生成客观小评
S1.199 REQ-19 prohibit 编造人物史实
S1.199 REQ-19 must 底部按钮为← 看完了，回长河全景
S1.201 context 3.5 第四屏五笔七墨 #hbh-brush，单屏零滚动六栏信息图大报，REQ-20
S1.202 REQ-20 must 1440×900 桌面视口完整单屏呈现，零纵向滚动条
S1.202 REQ-20 must 主网格 6 列 × 3 行，列宽 32px 196px minmax(0,1fr) 182px minmax(0,1fr) 206px
S1.202 REQ-20 must ≤ 1100px 窄屏平滑收缩
S1.202 REQ-20 may ≤ 1100px 窄屏滚动
S1.202 REQ-20 must 行高 minmax(0,1fr) 134px 18px，依次为六栏主体、134px 变法时间轴、18px 资料来源条
S1.202 REQ-20 must 三文字列以 justify-content: space-between 纵向铺满
S1.202 REQ-20 prohibit 文字列大片空洞
S1.203 context 六栏精确内容
S1.204 REQ-20 must 1. 栏 1 宽 32px，顶置 -4deg 朱砂宾虹印
S1.204 REQ-20 must 竖排名依次为笔墨分析 / 五笔七墨（35px 粗体）/ 黄山汤口
S1.205 REQ-20 must 2. 栏 2 宽 196px，含小像、享年 90 徽章及由白入黑简述
S1.205 REQ-20 must 五笔自绘 SVG 前四笔石青：平如锥画沙直线、圆如折钗股回环、留如屋漏痕错落点、重如高山坠石粗弧
S1.205 REQ-20 must 变笔以赭红综合混用曲折线表示
S1.205 REQ-20 must 立轴尺幅对比竖条标 171.5 × 96 cm
S1.206 REQ-20 must 3. 栏 3 宽 1fr，标题白宾虹 · 早年山水，展示早年疏淡山水如《仿倪云林图册》
S1.206 REQ-20 must 图上 3 处半透明米白定位说明卡，配 6px 朱红锚点
S1.206 REQ-20 must 底部三类题材占比横条为山水主体、花鸟蔬果兼涉、书法篆刻根柢
S1.207 REQ-20 must 4. 栏 4 宽 182px，用于七墨及积墨交互实验
S1.208 REQ-20 must 七墨依次浓、淡、破、泼、积、焦、宿，释义表首字赭红
S1.209 REQ-20 must 积墨实验左侧 92×92px 局部画布，内部 180×180 <canvas>，右侧大号号遍数
S1.209 REQ-20 must 1–12 遍渐变滑块默认第 3 遍，配 4 段动态文案
S1.209 REQ-20 must 拖动按 t = (n - 1) / 11 实时单次映射黑宾虹局部山石，保持黑里透亮
S1.209 REQ-20 must brightness: 1.50→0.76
S1.209 REQ-20 must contrast: 0.78→1.42
S1.209 REQ-20 must grayscale: 0.08→0.40
S1.209 REQ-20 must saturate: 1.00→0.50
S1.209 REQ-20 must 第 8 遍起叠撒 (n - 7) * 5 颗随机焦墨干笔微点
S1.210 REQ-20 must 白宾虹与黑宾虹四格对照留白 55% vs 12%
S1.210 REQ-20 must 淡墨 30% vs 18%
S1.210 REQ-20 must 浓墨 12% vs 35%
S1.210 REQ-20 must 积焦宿 3% vs 35%
S1.210 REQ-20 must 悬停任一格左右同墨阶联动高亮
S1.211 REQ-20 must 5. 栏 5 宽 1fr，以 #23211C 深墨底衬托 1955 年绝笔《黄山汤口》
S1.211 REQ-20 must 按实景区域定位 7 枚热点胶囊：淡·远峰云烟、破·明暗渗化、浓·山体阴凹、泼·坡脚淋漓、积·主峰最深、焦·干笔点睛、宿·前景苍涩
S1.211 REQ-20 must 底部并排两幅晚年积墨小图配如行夜山，昏黑中层层深厚
S1.212 REQ-20 must 6. 栏 6 宽 206px，名言竖线块配浑厚华滋阳文及黑墨团中天地宽阴文双印
S1.212 REQ-20 must 章法 · 深远高远平远采用 SVG 透视曲线图
S1.212 REQ-20 must 墨色趋向 · 一生采用 SVG 上升曲线标注六十岁变法起点
S1.212 REQ-20 must 三大数字为 90 享年、≈60 变法起、1955 绝笔
S1.213 REQ-20 must 底部 134px 变法 · 白 → 黑时间条采用白→米→灰→深墨线性渐变轨道
S1.213 REQ-20 must 5 个节点依次为 1880s–1910s 师古、1920s 贵池之游、1933 青城坐雨、瞿塘夜游、1948–55 晚年眼疾
S1.213 REQ-20 must 默认选中 1933 青城坐雨
S1.213 REQ-20 must 鼠标点击节点即时切换上方 15px 居中粗体解读及高亮光环
S1.213 REQ-20 must 节点支持键盘聚焦及 Enter/Space 操作
S1.215 context 第 3 章与第 4 章分隔
S1.217 context 4. 全站悬浮书童与离线 GraphRAG 对话系统，REQ-21
S1.219 context 4.1 前端悬浮像素小像与对话窗，REQ-22
S1.220 REQ-21 must 全站默认右下角固定悬浮像素小像，z-index: 100000
S1.220 REQ-22 must 小像高 152px，image-rendering: pixelated，3.4s 上下 7px 轻浮
S1.220 REQ-22 must 首次加载 1.2s 后弹出深褐气泡问问黄宾虹 ·｜点我聊聊，4.2s 后收起
S1.221 REQ-22 must Pointer Capture 追踪位移，曼哈顿距离 |dx| + |dy| > 4px 判为自由拖拽
S1.221 REQ-22 must 拖拽位置钳位于视口内
S1.221 REQ-22 must 位移未超过阈值时抬起切换 344×476px 对话窗
S1.221 REQ-22 must 按小像位于左/右半区向内侧避让，resize 时重算
S1.222 REQ-22 must [[人物:X]] 渲染为朱红虚线下划线徽标
S1.222 REQ-22 must [[地名:Y]] 渲染为青色虚线下划线徽标
S1.222 REQ-22 must HBH.onMention 点击地名切第一屏生命舆图并定位该城事件
S1.222 REQ-22 must HBH.onMention 点击人物切第三屏交游长河并打开该人深读
S1.223 REQ-22 must 本地 API 服务心跳保活
S1.223 REQ-22 must 保留最近 6 轮会话历史
S1.223 REQ-21 must 后端未启动或无 API Key 时给出明确启动指令或自动转纯检索证据模式，返回命中图谱三元组和年谱原文切片
S1.223 REQ-21 prohibit 后端未启动导致报错白屏
S1.223 REQ-21 prohibit 无 API Key 导致报错白屏
S1.225 context 4.2 后端混合 GraphRAG 检索与双层证据规范，REQ-23
S1.226 REQ-23 must 检索管线支持全离线索引
S1.227 REQ-23 must 1. 用 alias_map 和地名、概念、社团、作品词表做最长非重叠实体链接
S1.227 REQ-23 prohibit 将谱主黄宾虹本人作为泛化召回实体引入大量噪声边
S1.228 REQ-23 must 2. jieba BM25 召回 Top-40
S1.228 REQ-23 must 本地 BAAI/bge-small-zh-v1.5 稠密向量召回 Top-40
S1.228 REQ-23 must RRF k=60 融合取 Top-30
S1.229 REQ-23 must 3. 图谱一跳注入实体关联事件切片，最终截断 Top-8 文献切片
S1.229 REQ-23 must 外部画史综述卡按余弦阈值按需补充，Top-1 ≥ 0.58
S1.229 REQ-23 must 第二张综述卡 Top-2 ≥ 0.63
S1.230 REQ-23 must 4. 三层排序依次为焦点实体优先、关系优先级、距问句年份距离优先，三元组上限 28 条
S1.230 REQ-23 must 关系优先级为通信/悼念/师承/赠画 > 社团 > 画学 > 游历 > 创作
S1.230 REQ-23 must 自动组装中位年 ±8 年内最多 4 条时代背景大事
S1.231 REQ-23 must 年谱与图谱确凿史实带公元年份、虚岁年龄及年谱页码
S1.231 REQ-23 must 画史综述显式标注画史一般认为
S1.231 REQ-23 prohibit 捏造检索上下文未载书名
S1.231 REQ-23 prohibit 捏造检索上下文未载画名
S1.231 REQ-23 prohibit 捏造检索上下文未载年份
S1.231 REQ-23 prohibit 捏造检索上下文未载人名
S1.231 REQ-23 prohibit 捏造检索上下文未载引文
S1.231 REQ-23 must 史料未载时明确说明
S1.233 context 第 4 章与第 5 章分隔
S1.235 context 5. 五层可执行验收标准及交付规范，REQ-24
S1.237 REQ-24 prohibit 仅凭口头总结验收
S1.237 REQ-24 prohibit 仅凭肉眼略看验收
S1.237 REQ-24 must 交付前核验 5 层自动化及真机要求，物理未验部分单列待验
S1.237 REQ-24 must 任意零容忍红线失败即判验收失败
S1.237 REQ-24 must 失败退回修复后重跑失败、缺失或失效的检查
S1.237 REQ-24 must evidence.md 与验收视图汇总完整指标表
S1.237 REQ-24 must 脚本执行证据按注册测试结果汇总至 evidence.md 与验收视图
S1.237 REQ-24 must 真机截图随脚本日志和完整指标表归档至 evidence.md 与验收视图
S1.237 REQ-24 must 批次仅按注册测试结果判定
S1.237 REQ-24 prohibit 要求用户另交截图
S1.237 REQ-24 prohibit 要求用户另交操作日志
S1.237 REQ-24 prohibit 要求用户人工重放
S1.239 REQ-25 must 5.1 第一层数据解析与结构完整性全部细项违约计数严格为 0
S1.240 replaced S2.3 旧总数作废
S1.241 REQ-25 must 1. 全项目 .json / .js / .txt / .html 文件 UTF-8 BOM 数 = 0
S1.241 REQ-25 must 同范围 \ufffd 替换符数 = 0
S1.241 REQ-25 must 同范围非 URL 查询串连续 ?? 数 = 0
S1.242 REQ-25 must 2. hbh_events_raw.json 年份向前回跳次数 = 0
S1.242 REQ-25 must 正文段落误吞为 year_header 条数 = 0
S1.242 REQ-25 must 1865–1955 区间外非法年份数 = 0
S1.243 REQ-25 must 3. content_events、hbh_topics.json、hbh_source_layer.json、kg.nodes.events 四者 event_id 集合完全一致，差集大小 = 0
S1.243 REQ-25 must 跨文件 source_type 不一致条数 = 0
S1.244 REQ-25 must 4. hbh_locations 的 event_id 100% 存在主事件表，坏外键 = 0
S1.244 REQ-25 must hbh_interactions 的 event_id 100% 存在主事件表，坏外键 = 0
S1.244 REQ-25 must hbh_creations 的 event_id 100% 存在主事件表，坏外键 = 0
S1.244 REQ-25 must kg.edges 的 event_id 100% 存在主事件表，坏外键 = 0
S1.245 REQ-25 must 5. alias_map.json 指向多于一个标准名的碰撞 token 数 = 0
S1.245 REQ-25 must hbh_persons.json 重复 standard_name 数 = 0
S1.245 REQ-25 must first_mention > last_mention 数 = 0
S1.246 REQ-25 must 6. SCHOLAR_SOURCES 出现在 hbh_interactions 的条数 = 0
S1.246 REQ-25 must SCHOLAR_SOURCES 出现在社交图谱边的条数 = 0
S1.246 REQ-25 must event_year < person_birth_year - 2 的跨代交游条数 = 0
S1.247 REQ-25 must 7. 经纬度超出 [18,53] × [73,135] 条数 = 0
S1.247 REQ-25 must SCENIC_ONLY 名胜标为居住条数 = 0
S1.247 REQ-25 must hbh_residences.json 同地时段重叠数 = 0
S1.247 REQ-25 must 日期不符合 ^\d{4}(-\d{2}(-\d{2})?)?$ 条数 = 0
S1.248 REQ-25 must 8. hbh_topics 同时含具体主题与其他条数 = 0
S1.248 REQ-25 must 疾病健康混入非本人/非直系他人病逝条数 = 0
S1.248 REQ-25 must 革命政治仅因民国纪年误触发条数 = 0
S1.248 REQ-25 must 通信往来误命中百函条数 = 0
S1.248 REQ-25 must 通信往来误命中石函条数 = 0
S1.248 REQ-25 must 通信往来误命中函谷条数 = 0
S1.249 REQ-25 must 9. 情感 MENTIONS_CONCEPT 挂接非 HBH自撰事件条数 = 0
S1.249 REQ-25 must 单字高噪情感词误触发条数 = 0
S1.250 REQ-25 must 10. 重复边 (source, target, type, event_id) 数 = 0
S1.250 REQ-25 must 悬空 source 数 = 0
S1.250 REQ-25 must 悬空 target 数 = 0
S1.250 REQ-25 must 空串 "" 端点数 = 0
S1.250 REQ-25 must 同一边类型混用不同节点类型作 target 数 = 0，包括 CREATED 混塞 event_id
S1.252 REQ-26 must 5.2 第二层由独立脚本执行五套正交交叉检验并核算统计质量达标情况
S1.252 REQ-26 prohibit 使用抽取同算法自证
S1.253 REQ-26 prohibit 1. 人物召回率验证复用抽取所用分词器
S1.254 REQ-26 must 检验 1：从 X（YYYY—YYYY）生卒年括注提取全部同代人，精确+子串覆盖率 ≥ 95%
S1.255 REQ-26 must 检验 2：百家姓 + 1~3 字且频次 ≥ 5 的候选穷举差集
S1.255 REQ-26 must 高置信未收录人物逐条核查归因
S1.255 REQ-26 must 确认漏录人物补入词表
S1.256 REQ-26 must 检验 3：独立正则覆盖 4 类强上下文 X《Y》著作、与/偕X订交、为/赠X作画、X，字/号Y
S1.256 REQ-26 must 命中 ≥ 2 类且词表缺失者核查清零
S1.257 REQ-26 must 检验 4：语料 20 等分生成累积饱和度曲线
S1.257 REQ-26 must 末 3 段新增人物均值 < 5 人/段
S1.258 REQ-26 must 检验 5：seed=42 从长度 ≥ 50 字的正文盲抽 30 条
S1.258 REQ-26 must 输出盲抽人工复核对照表
S1.259 context 2. 交游及主题质量阈值
S1.260 REQ-26 must hbh_interactions.json 的其他类型占比 ≤ 15%
S1.261 REQ-26 must 政治主题定向假阳性探针抽检误报率 ≤ 5%
S1.261 REQ-26 must 教学主题定向假阳性探针抽检误报率 ≤ 5%
S1.261 REQ-26 must 通信主题定向假阳性探针抽检误报率 ≤ 5%
S1.261 REQ-26 must 展览主题定向假阳性探针抽检误报率 ≤ 5%
S1.261 REQ-26 must 出版主题定向假阳性探针抽检误报率 ≤ 5%
S1.261 REQ-26 must 收藏主题定向假阳性探针抽检误报率 ≤ 5%
S1.261 REQ-26 must 笔墨主题定向假阳性探针抽检误报率 ≤ 5%
S1.262 REQ-26 must 扫描佛禅、诗词、寿辰、赈灾等意外主题先验，将高频主题显式纳入标签体系
S1.263 context 3. 知识图谱独立反例核查与盲抽评测
S1.264 REQ-26 must 固定 seed=42 随机盲抽 n = 150 条事件，以独立规则和抽样人工复核评测关系
S1.264 REQ-26 must 核心 5 类关系 WROTE_TO、CREATED、EXHIBITED_AT、MOURNED、GIFTED_ARTWORK 综合 F1 ≥ 90%
S1.265 REQ-26 must 核查 WROTE_TO 方向准确率
S1.265 REQ-26 must 核查 GIFTED_ARTWORK 方向准确率
S1.265 REQ-26 must 核查 TAUGHT 门生与 bio_snippets 一致率
S1.265 REQ-26 must 清扫 MOURNED 漏检
S1.266 REQ-26 must HBH自撰黄金事件零边率 ≤ 15%
S1.266 REQ-26 must 报告全图各节点类孤立占比
S1.266 REQ-26 must organizations 孤立 = 0
S1.266 REQ-26 must places 孤立 ≤ 5%
S1.266 REQ-26 must 检查事件 ≥ 10 且边/事件 < 0.5 的年度低谷并说明史料原因
S1.268 context 5.3 第三层数据与前端契约守恒及资源零断链，REQ-27
S1.269 context 1. 数值严密守恒
S1.270 REQ-27 must HBH_OVERVIEW.meta.metrics.persons 等于上游人物 JSON 真实长度，0 偏差
S1.270 REQ-27 must HBH_OVERVIEW.meta.metrics.interactions 等于上游交游 JSON 真实长度，0 偏差
S1.270 REQ-27 must HBH_OVERVIEW.meta.metrics.locations 等于上游地点 JSON 真实长度，0 偏差
S1.270 REQ-27 must HBH_OVERVIEW.meta.metrics.creations 等于上游创作 JSON 真实长度，0 偏差
S1.270 REQ-27 must HBH_OVERVIEW.meta.metrics.topics 等于上游主题 JSON 真实长度，0 偏差
S1.270 REQ-27 must HBH_OVERVIEW.meta.metrics.kgEdges 等于上游图谱边 JSON 真实长度，0 偏差
S1.271 REQ-27 must sum(y.total for y in HBH_RIVER.years) === len(hbh_interactions)
S1.271 REQ-27 must 逐年 y.total === sum(y.layers.values())
S1.271 REQ-27 must 6 层河道年度合计逐年等于 years[i].total
S1.272 REQ-27 must life_journey.json 与 life_journey.js 内容完全一致
S1.272 REQ-27 must 覆盖 1865..1955 全部 91 年
S1.272 REQ-27 must anchor.place 100% 命中 cities 字典
S1.272 REQ-27 must moves.from 100% 命中 cities 字典
S1.272 REQ-27 must moves.to 100% 命中 cities 字典
S1.272 REQ-27 must travels.place 100% 命中 cities 字典
S1.273 REQ-27 must hbh_brush_data.js 全部画论原话按行号回查 huangbinhong_simplified.txt，关键子串 100% 命中
S1.274 REQ-27 must 2. 静态扫描 HTML 图片相对路径，磁盘存在率 100%
S1.274 REQ-27 must 静态扫描全部外置 JS 图片相对路径，磁盘存在率 100%
S1.274 REQ-27 must 静态扫描作品清单图片相对路径，磁盘存在率 100%
S1.274 REQ-27 prohibit 未挂载的重复死数据文件
S1.276 context 5.4 第四层 Playwright 真实浏览器逐屏交互及状态机，REQ-28
S1.277 REQ-28 must 用 Playwright 在本地静态服务直接加载实际入口，以真实 Chromium 依次在 1440×900 主展示屏及 1100×800 窄屏执行全套交互断言
S1.277 REQ-15 must 本地静态服务实际入口用 Playwright 真实 Chromium 在 1440×900 和 1100×800 逐屏核验布局、动效时序与交互
S1.278 REQ-28 must 1. 遍历 5 屏及全部弹窗后 console.error = 0
S1.278 REQ-28 must pageerror = 0
S1.278 REQ-28 must HTTP 状态码 ≥ 400 的请求数 = 0
S1.278 REQ-28 must 已加载 <img> 中 naturalWidth === 0 的破图数 = 0
S1.279 REQ-28 must 2. 卷首 Enter 切入 #map
S1.279 REQ-28 must 点击启卷切入 #map
S1.279 REQ-28 must 移至视口顶缘导航滑出
S1.279 REQ-28 must 移开 2.2s 后导航收起
S1.279 REQ-28 must 验页面收到Alt+Tab时循环
S1.280 context 3. 生命舆图完整状态机验证
S1.281 REQ-28 must mapPane/world 覆盖全视口
S1.281 REQ-28 must 左上 .map-title 的 boundingBox 位于底图区域内部
S1.281 REQ-28 prohibit 上方额外白边切割条
S1.281 REQ-28 prohibit 左侧额外白边切割条
S1.282 REQ-28 must 起卷前 3s 停在 1865
S1.282 REQ-28 must 随后播放年份递增
S1.282 REQ-28 must 播放时青线出现
S1.282 REQ-28 must 播放时动点出现
S1.282 REQ-28 must 右侧记录逐步显现
S1.282 REQ-28 must #screenLines SVG 引线非空
S1.283 REQ-28 must 暂停后分别点击和拖拽时间轴跳至 1907 迁沪，大年份数字为 1907
S1.283 REQ-28 must 1907 定居地同步刷新为上海
S1.283 REQ-28 must 1907 当年记录文本同步刷新
S1.283 REQ-28 must 暂停后分别点击和拖拽时间轴跳至 1937 迁北平，大年份数字为 1937
S1.283 REQ-28 must 1937 定居地同步刷新为北平
S1.283 REQ-28 must 1937 当年记录文本同步刷新
S1.283 REQ-28 must 暂停后分别点击和拖拽时间轴跳至 1948 迁杭，大年份数字为 1948
S1.283 REQ-28 must 1948 定居地同步刷新为杭州
S1.283 REQ-28 must 1948 当年记录文本同步刷新
S1.283 REQ-28 must 暂停后分别点击和拖拽时间轴跳至 1955，大年份数字为 1955
S1.283 REQ-28 must 1955 定居地同步刷新为杭州
S1.283 REQ-28 must 1955 当年记录文本同步刷新
S1.283 REQ-28 prohibit 任何跳转后残留旧年数据
S1.284 REQ-28 must 地图区派发滚轮缩放后 trans.s 改变且在 [0.72, 2.45] 内
S1.284 REQ-28 must 滚轮缩放后跨界 SVG 引线起点同步重算
S1.284 REQ-28 must 地图区拖拽后跨界 SVG 引线起点同步重算
S1.285 REQ-28 must 点击黄山或上海节点，右栏切为 <地名>｜全部事件
S1.285 REQ-28 must 城市事件条数与数据源一致
S1.285 REQ-28 prohibit 列表内滚轮改变地图缩放
S1.286 REQ-28 must 离开舆图后 rAF 停止空转
S1.286 REQ-28 must 返回舆图状态完好
S1.287 REQ-28 must 4. 实景山水 18 处木牌 DOM 数与数据源一致
S1.287 REQ-28 must 每条木牌引线严格竖直
S1.287 REQ-28 must 水墨游踪启动并推进
S1.287 REQ-28 must 要地浮注出现
S1.287 REQ-28 must 点击隐去游踪后游踪层隐藏
S1.287 REQ-28 must 点击显示游踪后恢复
S1.287 REQ-28 must 点击重游归零重走
S1.287 REQ-28 must 点击黄山木牌打开宣纸画作窗
S1.287 REQ-28 must 黄山窗打开时游踪自动淡化
S1.287 REQ-28 must 黄山窗打开时游踪自动暂停
S1.287 REQ-28 must 点击右侧分类头打开分类查看器
S1.287 REQ-28 must 点击单幅作品打开单作查看器
S1.287 REQ-28 must 点击地名或分类窗内作品打开卷轴放大窗
S1.287 REQ-28 prohibit 查看器破图
S1.287 REQ-28 prohibit 卷轴放大窗破图
S1.288 context 5. 交游长河双视图验证
S1.289 REQ-28 must 长河态完整渲染 6 条河带 <path>
S1.289 REQ-28 must 长河态渲染 295 颗墨点，另核对真实人物数据
S1.289 REQ-28 must 长河态完整渲染 12 张肖像卡
S1.289 REQ-28 must 12 张卡片 boundingBox 两两交集面积均为 0
S1.289 REQ-28 must 点击圈层色带后其余圈层透明度降为 0.24
S1.289 REQ-28 must 点击核心人物卡片或墨点进入个人深读
S1.289 REQ-28 must 个人往来次数与数据源一致
S1.289 REQ-28 must 点击返回恢复全景
S1.290 REQ-28 must 切换生命线后完整渲染 48 行甘特条
S1.290 REQ-28 must 渲染 ①②③ 标志
S1.290 REQ-28 must 下半区桑基图完整渲染
S1.290 REQ-28 must 点击张善孖后其余 47 行压暗至 0.16
S1.290 REQ-28 must 右栏展示张善孖档案
S1.290 REQ-28 must 悬停桑基流带触发高亮提示
S1.291 REQ-28 must 6. 五笔七墨在 1440×900 时 document.documentElement.scrollHeight <= 900
S1.291 REQ-28 must 五笔 5 个 SVG 全部非空
S1.291 REQ-28 must 拖动积墨滑块 1 → 6 → 12 时 #bxJiNum 逐次正确
S1.291 REQ-28 must 1 → 6 → 12 对应文案区间正确
S1.291 REQ-28 must 1 → 6 → 12 的 Canvas 像素平均亮度单调变深
S1.291 REQ-28 must 悬停墨色对照格后两侧同阶同步高亮
S1.291 REQ-28 must 依次点击底部 5 个变法节点，#bxTlRead 切换正确
S1.291 REQ-28 prohibit 出现 #bxWarn.on 缺图警告条
S1.292 REQ-28 prohibit 7. 小像拖动 > 20px 误弹对话窗
S1.292 REQ-28 must 单击小像打开弹窗
S1.292 REQ-28 must 弹窗完全位于视口内
S1.292 REQ-28 must 发送黄宾虹晚年与傅雷的交往等测试问句，返回年份
S1.292 REQ-28 must 回答包含年龄
S1.292 REQ-28 must 回答包含 [[人物:傅雷]] 实体标签
S1.292 REQ-28 must 回答包含 [[地名:...]] 实体标签
S1.292 REQ-28 must 点击 [[人物:傅雷]] 切入交游长河并定位傅雷深读
S1.292 REQ-28 must 点击地名切入生命舆图并定位对应城市
S1.292 REQ-28 must 停止后端后重发问句显示明确离线降级提示
S1.292 REQ-28 prohibit 降级时产生未捕获异常
S1.294 context 5.5 第五层真机视觉审查及直接拒收，REQ-29
S1.295 REQ-29 must 逐一核对 10 个必检画面的 1440×900 渲染状态
S1.295 REQ-29 must 关键屏另核对 1100×800 渲染状态
S1.295 REQ-29 must 逐画面执行注册视觉断言
S1.295 REQ-29 must 同一注册套件内生成并归档 10 个必检状态的 1440×900 真机截图
S1.295 REQ-29 must 同套件另生成并归档关键屏 1100×800 真机截图
S1.295 REQ-29 must 在验收视图轮播中逐张核对真机截图
S1.295 REQ-29 must 未核实的真实设备物理效果单列待验
S1.295 REQ-29 prohibit 用无头预检替代真机核验
S1.295 REQ-29 must 任一列明视觉缺陷直接判不通过
S1.296 REQ-29 must 1. 必检画面①卷首全屏
S1.296 REQ-29 must ②生命舆图起卷及播放态可见全铺古地图、左上悬浮标题、青红双线、跨界引线及右侧流式年表
S1.296 REQ-29 must ③舆图暂停跳转至 1937 或 1948 后点击某城展开全部事件
S1.296 REQ-29 must ④实景山水全屏含 18 木牌、水墨游踪、要地浮注、右侧团扇及作品流
S1.296 REQ-29 must ⑤实景山水地名弹窗及卷轴放大窗
S1.296 REQ-29 must ⑥交游长河 ThemeRiver 全屏含 12 肖像卡零重叠
S1.296 REQ-29 must ⑦交游生命线 48 人瀑布甘特及桑基图
S1.296 REQ-29 must ⑧交游生命线单人聚光及右侧个人深读档案
S1.296 REQ-29 must ⑨五笔七墨六栏大报及积墨滑块对比态
S1.296 REQ-29 must ⑩悬浮小像展开 GraphRAG 对话窗并显示可点击实体徽标
S1.297 context 2. 一票否决视觉红线
S1.298 REQ-29 prohibit 生命舆图未全屏铺底
S1.298 REQ-29 prohibit 标题切入顶部独立白底色块
S1.298 REQ-29 prohibit 标题切入左侧独立白底色块
S1.298 REQ-29 prohibit 说明切入顶部独立白底色块
S1.298 REQ-29 prohibit 说明切入左侧独立白底色块
S1.299 REQ-29 prohibit 文字相互压盖重叠
S1.299 REQ-29 prohibit 卡片相互压盖重叠
S1.299 REQ-29 prohibit 标牌相互压盖重叠
S1.299 REQ-29 prohibit 图例与其他元素压盖重叠
S1.299 REQ-29 prohibit 文字被容器截断
S1.299 REQ-29 prohibit 卡片被容器截断
S1.299 REQ-29 prohibit 标牌被容器截断
S1.299 REQ-29 prohibit 图例被容器截断
S1.299 REQ-29 prohibit 文字因对比不足难以辨认
S1.299 REQ-29 prohibit 卡片因对比不足难以辨认
S1.299 REQ-29 prohibit 标牌因对比不足难以辨认
S1.299 REQ-29 prohibit 图例因对比不足难以辨认
S1.300 REQ-29 prohibit SVG 图形越出画布边界
S1.300 REQ-29 prohibit SVG 线条断开
S1.300 REQ-29 prohibit 端点漂移脱离城市
S1.300 REQ-29 prohibit 端点漂移脱离墨点
S1.301 REQ-29 prohibit 页面出现 ?? 乱码
S1.301 REQ-29 prohibit 页面出现 NaN
S1.301 REQ-29 prohibit 页面出现 undefined
S1.301 REQ-29 prohibit 页面出现 [object Object]
S1.301 REQ-29 prohibit 页面出现破图图标
S1.301 REQ-29 prohibit 页面出现缺图占位块
S1.302 REQ-29 prohibit 通用蓝紫科技渐变
S1.302 REQ-29 prohibit 发光霓虹边框
S1.302 REQ-29 prohibit 左侧彩色竖条提示框
S1.302 REQ-29 prohibit 四格后台 KPI 大卡片
S1.305 context 第 5 章与补充执行说明分隔
S1.307 REQ-03 must 核实项目根目录 raw_data/黄賓虹年譜黄賓虹年譜1.doc，申报大小 2.52 MB
S1.307 REQ-05 must 以用户报告的本机 Python 预装环境为核验输入，检查 win32com.client、zhconv、olefile、fastapi、uvicorn、playwright、PIL、networkx、scipy 实际可用性
S1.307 REQ-06 may 繁简转换直接用 zhconv 或项目环境内 opencc
S1.307 REQ-04 must 先完成 Phase 1 OpenSpec 需求和架构规格
S1.307 REQ-04 must 将 tasks.md 拆为细粒度任务
S1.307 REQ-04 must 规格阶段之后推进数据工程和交叉核验
S1.307 REQ-04 must 归档数据工程检查点
S1.307 REQ-04 must 正式前端编码前生成可交互 docs/changes/<change-id>/prototype/index.html
S1.307 REQ-04 must 在主对话提交原型供用户评审定稿
S1.307 REQ-04 must 所有过程产物、数据、代码和测试证据仅落盘当前目标项目工作区
S2.1 context 第 2 版补充明确两点需求裁决，未涉及部分沿用 S1
S2.3 REQ-25 must 第1至第10组每项违约计数严格为0，原14项口径作废
S2.3 REQ-25 must 第一层完整性自动校验逐项执行第 1 至第 10 组全部细项断言
S2.4 REQ-16 must 2. 卷首引文传统朱砂细竖线保留在宣纸书卷语境，待阶段二前置交互原型评审最终定稿
S2.4 REQ-20 must 五笔七墨大报紧凑 2×2 文字排印保留在宣纸书卷语境，待阶段二前置交互原型评审最终定稿
S2.4 REQ-13 prohibit 全站使用后台 KPI 卡片
S2.4 REQ-13 prohibit 全站使用现代提示框左色条
S2.4 REQ-13 prohibit 全站使用通用看板套壳
S2.4 REQ-29 prohibit 后台 KPI 卡片通过视觉验收
S2.4 REQ-29 prohibit 现代提示框左色条通过视觉验收
S2.4 REQ-29 prohibit 通用看板套壳通过视觉验收
S2.6 REQ-04 must 重新完成 prd.md，正文简洁凝练并完整保留约束和数字口径
S2.6 REQ-04 prohibit prd.md 正文堆叠重复长段
S2.6 REQ-04 must 后续完成 design.md
S2.6 REQ-04 must 后续完成分模块 specs/
S2.6 REQ-04 must 后续完成细粒度 tasks.md
S2.6 REQ-04 must 后续完成 test.md
S2.6 REQ-04 must 开展 Phase 1 规格评审
S2.6 REQ-04 must 规格评审通过后直接推进数据工程
S2.6 REQ-06 must 真实解析 raw_data/黄賓虹年譜黄賓虹年譜1.doc
S2.6 REQ-05 must 产出全部数据表
S2.6 REQ-11 must 产出真实知识图谱
S2.6 REQ-25 must 跑完第一层零违约校验
S2.6 REQ-26 must 跑完第二层五套正交交叉核验
S2.6 REQ-04 must 归档真实检查点
S2.6 REQ-04 must 数据全部核验通过后先产出前端交互原型 docs/changes/digital-huangbinhong/prototype/index.html
S2.6 REQ-04 must 在主对话提交原型供用户评审定稿
S3.1 REQ-14 must 系统截获Alt+Tab时支持]替代
S3.1 REQ-14 prohibit 输入框按]切卷
S3.1 REQ-14 prohibit 可编辑区按]切卷
S3.1 REQ-14 prohibit 输入法组字时按]切卷
S3.1 REQ-28 must B02卷首非编辑区实按]五次逐屏回卷首
S3.1 REQ-28 must 逐次断言hash与激活项
S3.1 REQ-28 must 验三种编辑态按]不切卷
S3.1 REQ-28 prohibit 据合成Alt+Tab判系统未拦截
S3.2 context Windows拦截Alt+Tab由S3.1裁决
```
