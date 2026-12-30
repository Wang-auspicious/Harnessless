---
id: digital-huangbinhong-test
project: digital-huangbinhong
description: 数字黄宾虹二十九项需求、七十四项任务与五层独立自动化验收计划
type: test
version: 1.0.1
status: frozen
depends_on: [baseline-constraints, digital-huangbinhong-proposal, digital-huangbinhong-prd, digital-huangbinhong-design, digital-huangbinhong-spec, digital-huangbinhong-tasks]
updated_at: 2026-12-22T23:58:53.946Z
---

# 数字黄宾虹验收计划

## 一、依据与范围

[user_fact] 沿用三版需求及S2.3、S2.4、S2.6、S3.1裁决，依据PRD 1.0.1、设计1.0.2、规格1.0.4、任务1.0.3。第六节AC-01至AC-29的29项condition及同号规格REQ-01至REQ-29已列全部输入、正反例、动作、预期与边界。各标题 SHALL 逐项执行同号P条款、规格及PRD第五节对应sourceIds的全部参数、公式、禁项和例外。数量与集合分判，AC-12、AC-15独立登记。

## 二、唯一集成批次

`core-builder`实施自测，`qa-visual-verifier`独立执行、报告、复验和签署。每个集成候选仅从项目根以相对路径启动一次后台批次：

```powershell
python tests/run_acceptance.py --candidate checkpoints/C5/current/manifest.json --registry tests/registry.json --select failed,missing,stale --background
```

按REQ-24锁定候选及依赖，仅重跑失败、缺失或失效项。

## 三、C3→C4

按AC-04、25–27，非抽取作者独立核G01–10各细项零违约、五套正交、图谱盲评及契约预检。1.5.5待1.5.2–1.5.4及1.7.7通过，回读两TXT六JS，处理差异后归档C3。架构和资产就绪才制作交互原型并提交主对话迭代。1.6.3未核实用户明确确认同版前，禁止正式前端编码。

## 四、浏览器与判定

按REQ-28、29用唯一Playwright套件复用一个隔离无头Chromium，直载E的实际`web/index.html`，另验本地直开。先1440×900后1100×800各跑B01–09及V01–10。独立场景重置，联动保留状态。B02系统截键用`]`，实测三种编辑态不切卷。按候选、视口、画面登记20组合，非编码作者独立执行归档、轮播及渲染断言。禁前台窗口、抢焦点、资源管理器重开、个人配置及系统打印窗。

仅据`tests/results/<candidate>/registered.json`判定，五层必检自动项全部有效通过才判批次通过。无需另交截图、日志、证据文件或人工重放。真机色彩、物理可读性及系统截键未测列`physical_pending`，不以无头结果代替。

## 五、74项任务验证命令

以下按任务清单实际编号列出卡片验证命令。含 `&&` 的原卡命令由宿主拆为顺序直接步骤，前步失败即停止，不作为 PowerShell 5.1 复合语法执行。各卡只执行本卡适用的局部检查；集成候选只使用第二节唯一批次命令。

|任务|准确验证命令|
|---|---|
|1.1.1|`python tests/test_word_pages.py`|
|1.1.2|`python tests/test_environment.py`|
|1.1.3|`python tests/test_checkpoint.py`|
|1.2.1|`python scripts/build_pages.py && python tests/check_pages.py`|
|1.2.2|`python tests/test_chronology.py`|
|1.2.3|`python tests/test_sources.py`|
|1.2.4|`python scripts/build_text.py && python tests/check_text.py`|
|1.2.5|`python scripts/build_events.py && python tests/check_events.py`|
|1.2.6|`python scripts/build_sources.py && python tests/check_sources.py`|
|1.3.1|`python tests/test_people.py`|
|1.3.2|`python scripts/build_aliases.py && python tests/check_aliases.py`|
|1.3.3|`python scripts/build_circles.py && python tests/check_circles.py`|
|1.3.4|`python scripts/build_social.py && python tests/check_social.py`|
|1.3.5|`python tests/test_geography.py`|
|1.3.6|`python scripts/build_locations.py && python tests/check_locations.py`|
|1.3.7|`python scripts/build_residences.py && python tests/check_residences.py`|
|1.3.8|`python tests/test_themes.py`|
|1.3.9|`python scripts/build_health.py && python tests/check_health.py`|
|1.3.10|`python scripts/build_topics.py && python tests/check_topics.py`|
|1.3.11|`python scripts/build_creations.py && python tests/check_creations.py`|
|1.3.12|`python scripts/build_density.py && python tests/check_density.py`|
|1.4.1|`python tests/test_graph.py`|
|1.4.2|`python scripts/build_graph.py && python tests/check_graph.py`|
|1.4.3|`python scripts/build_cards.py && python tests/check_cards.py`|
|1.4.4|`python tests/test_index.py`|
|1.4.5|`python scripts/build_indexes.py && python tests/check_indexes.py`|
|1.4.6|`python tests/test_search.py`|
|1.4.7|`python tests/test_api.py`|
|1.4.8|`python tests/test_data_cases.py`|
|1.4.9|`python tests/test_integrity.py`|
|1.5.1|`python tests/test_sampling.py`|
|1.5.2|`python tests/test_person_recall.py`|
|1.5.3|`python tests/test_theme_quality.py`|
|1.5.4|`python tests/test_graph_quality.py`|
|1.7.1|`python tests/test_publish_data.py`|
|1.7.2|`python scripts/build_journey.py && python tests/check_journey.py`|
|1.7.3|`python scripts/build_overview.py && python tests/check_overview.py`|
|1.7.4|`python scripts/build_atlas.py && python tests/check_atlas.py`|
|1.7.5|`python scripts/build_river.py && python tests/check_river.py`|
|1.7.6|`python scripts/build_brush.py && python tests/check_brush.py`|
|1.7.7|`python scripts/build_views.py && python tests/check_views.py`|
|1.5.5|`python tests/test_independent.py`|
|1.6.1|`python scripts/build_assets.py && python tests/check_assets.py`|
|1.6.2|`python scripts/build_prototype.py && python tests/check_prototype.py`|
|1.6.3|`python tests/test_prototype_gate.py`|
|1.7.8|`python scripts/build_paper.py && python tests/check_paper.py`|
|1.7.9|`node --test tests/store.test.js`|
|1.7.10|`node --test tests/prologue.test.js`|
|1.7.11|`node --test tests/map_clock.test.js`|
|1.7.12|`node --test tests/map_routes.test.js`|
|1.7.13|`node --test tests/map_notes.test.js`|
|1.7.14|`node --test tests/map.test.js`|
|1.7.15|`node --test tests/atlas_trail.test.js`|
|1.7.16|`node --test tests/atlas.test.js`|
|1.7.17|`node --test tests/river_layout.test.js`|
|1.7.18|`node --test tests/lifelines.test.js`|
|1.7.19|`node --test tests/river.test.js`|
|1.7.20|`node --test tests/ink.test.js`|
|1.7.21|`node --test tests/brush.test.js`|
|1.7.22|`node --test tests/assistant.test.js`|
|1.8.1|`node --test tests/app.test.js`|
|1.8.2|`python scripts/build_entry.py && python tests/check_entry.py`|
|1.8.3|`python tests/test_contracts.py`|
|1.9.1|`python tests/test_browser_shell.py`|
|1.9.2|`python tests/test_browser_map.py`|
|1.9.3|`python tests/test_browser_art.py`|
|1.9.4|`python tests/test_browser_assistant.py`|
|1.9.5|`python tests/test_visual.py`|
|1.9.6|`python tests/test_browser_suite.py`|
|1.9.7|`python scripts/build_registry.py && python tests/check_registry.py`|
|1.9.8|`python tests/test_batch.py`|
|1.9.9|`python tests/test_acceptance.py`|
|1.9.10|`python scripts/build_candidate.py && python tests/check_candidate.py`|
|1.10.1|`python tests/run_acceptance.py --candidate checkpoints/C5/current/manifest.json --registry tests/registry.json --select failed,missing,stale --background`|

当前任务正文中1.4.7范围包含 `service/entry.py`；1.7.1至1.7.7在1.5.5之前，1.5.5依赖1.7.7，1.7.8至1.7.22逐卡依赖1.6.3。独立旧卡未提供，不能声明实测无差异。

## 六、注册验收计划

宿主按 `revise acceptancePlan={"fromTest":true}` 读取下列唯一计划。每个标题对应同号章节的完整输入、操作、观察值、反例和例外。浏览器局部验收器由同一套件汇合，不重复注册文件。注册与执行状态以宿主实际结果为准。

```acceptance-plan
{
  "criteria": [
    {"id":"AC-01","requirementId":"REQ-01","taskId":"1.9.8","required":true,"kind":"integration","sourceIds":["S1.5"],"condition":"A.delivery读取C5清单并打开真实入口，核结构化年谱、人物地理图谱、五屏宣纸展厅和离线GraphRAG均存在且同批，展示记录可回查原段；缺索引、断链或跨版失败。"},
    {"id":"AC-02","requirementId":"REQ-02","taskId":"1.4.8","required":true,"kind":"functional","sourceIds":["S1.5"],"condition":"D.provenance遍历1865–1955正文、统计及综述，主史料唯一且为指定原始年谱，原文页段偏移及推导输入规则可查；外部综述单标画史一般认为，不写入年谱事实。"},
    {"id":"AC-03","requirementId":"REQ-03","taskId":"1.4.8","required":true,"kind":"integration","sourceIds":["S1.8","S1.9","S1.307"],"condition":"D.inputs只读打开raw_data/黄賓虹年譜黄賓虹年譜1.doc，实测大小和页数并对照2.52MB、约637及保存638页，核金华出生至杭州去世91年。扫描六区资源清单及所有页面引用，逐图验证相对路径、图权、解码和离线显示，外链图床、CDN字体、白块和破图均0，仅规定肖像可退姓氏。"},
    {"id":"AC-04","requirementId":"REQ-04","taskId":"1.1.3","required":true,"kind":"integration","sourceIds":["S1.12","S1.13","S1.14","S1.15","S1.307","S2.6"],"condition":"A.gates核OpenSpec文档、74卡文件函数命令、工作区边界、独立身份、真实可回退检查点及C1至C6顺序；核原证、外部标注和脏数据处理，拒伪造跳过、紧凑模块形式化拆工及依赖未齐或文件重叠的并行。1.4.9后完成独立两层及1.7.1–1.7.7，1.5.5归档通过后才讨论并直开目标原型、提交主对话迭代；同版明确确认前阻断1.7.8–1.7.22。注入B中断、错版及缺件，重启回退逐文件恢复A的数据、展示、索引，不混读。"},
    {"id":"AC-05","requirementId":"REQ-05","taskId":"1.4.8","required":true,"kind":"nonfunctional","sourceIds":["S1.21","S1.307","S2.6"],"condition":"D.pipeline实际导入S1.307所列九项依赖，用Python执行清洗抽取建图审计，带BOM外部输入以utf-8-sig读取，实际生成全部表与中间产物；逐文件无BOM UTF-8，乱码连续问号及替换符0，缺依赖、缺件或旧批补件失败。"},
    {"id":"AC-06","requirementId":"REQ-06","taskId":"1.4.8","required":true,"kind":"functional","sourceIds":["S1.24","S1.25","S1.26","S1.27","S1.28","S1.29","S1.30","S1.307","S2.6"],"condition":"D.pages_dates真实重排指定DOC，逐页段对照起页TSV、偏移表和跨页片段，实际简体TXT逐锚匹配、去锚还原，保留序言世系索引不作事件。正文1865–1955行首公元年头≤60字、无引文且非降，61字、页眉、1912追述1911和粘连存考不误吞。逐测数字及中文月日、廿卅闰月和六种模糊词，精度与原词保留；1955-03-25后含9月15日补记1948标补遗，不入轨迹。"},
    {"id":"AC-07","requirementId":"REQ-07","taskId":"1.4.8","required":true,"kind":"functional","sourceIds":["S1.33","S1.34","S1.35","S1.36","S1.37","S1.38"],"condition":"D.sources逐分支测按语、引用、自撰强信号、来信、兜底五级行首短路，核0.95、0.90、0.90、0.85或他述0.60–0.85、0.60。谦称限前8字，致信第一人称第50/51/150/151字分别强自撰、弱自撰、弱自撰、不据此自撰；他信裸提谱主不误收。每事件唯一分类置信度，来源表与图谱逐键一致。"},
    {"id":"AC-08","requirementId":"REQ-08","taskId":"1.4.8","required":true,"kind":"functional","sourceIds":["S1.41","S1.42","S1.43","S1.44","S1.46","S1.47","S1.48","S1.50","S1.51"],"condition":"D.people核2–4字生卒括注全部分隔符、生年1750–1950及寿命小于110年、非法前缀过滤、手工及21本人别名；三组异名归一、陈三立字号无丢失、碰撞阻断、最长非重叠。生年前3年排除前2年不因此排除；研究源双标且无长伴交游社交边，古人干支和±50字纯仿古排除。±100字依序判11形态，其他≤15%。按提及范围、交往动作独立去重，核40年5次长伴、六圈与跨圈原证，1930提及10次不替代1940通信2次交往峰年，并列取早，无交往者不入河。"},
    {"id":"AC-09","requirementId":"REQ-09","taskId":"1.4.8","required":true,"kind":"functional","sourceIds":["S1.54","S1.55","S1.56","S1.57","S1.58","S1.59","S1.60"],"condition":"D.places逐测旧称归并、纬18–53经73–135、沪杭苏穗±6字动作和宁闽禁词。居沪、赴黄山、寄北平、上海画黄山图依次四分；12名胜无居住，亲历限±35字本人动作，画派时期、他人、转寄来友、题名及画论不入游历。四期按真实迁居日交界归新居，逐日逐年91年无重叠缺口，不填假元旦。"},
    {"id":"AC-10","requirementId":"REQ-10","taskId":"1.4.8","required":true,"kind":"functional","sourceIds":["S1.64","S1.66","S1.67","S1.68","S1.69","S1.70","S1.71","S1.72","S1.73"],"condition":"D.themes核15具体主题及其他互斥、正文1:1；民国、四机构词、石函百函函谷不误触，执教和致函正例命中，展览疾病核主语并全量锁定病历，亲属单列。核六类创作六题材，2–40字题名就近绑定动作，非本人文献逐类排除。91年逐年月事件和去锚字数守恒，未知月不摊；1907后五年均值10时3条799字沉默，4条或800字不判。"},
    {"id":"AC-11","requirementId":"REQ-11","taskId":"1.4.8","required":true,"kind":"functional","sourceIds":["S1.76","S1.77","S1.79","S1.80","S1.81","S1.82","S1.83","S2.6"],"condition":"D.graph核实际六类节点、7/9/20/5概念、九类有向关系七字段及原证。非确认自撰和裸高噪单字不挂情感，画题无游历，五名同辈不作弟子，仅审查不参展，不明受赠及泛称碎片拒绝。四元键唯一，源目标非空存在且目标类型单义，创作指作品、悼念指人物，零悬空重复及无据关系。"},
    {"id":"AC-12","requirementId":"REQ-12","taskId":"1.9.1","required":true,"kind":"ui","sourceIds":["S1.102","S1.109"],"condition":"W.shell直接加载实际web/index.html，验证单入口恰有prologue、map、atlas、river、brush五个position:fixed且inset:0的全屏隔离层。逐点共享导航、逐改五个hash并点击人物和地名徽标，核当前屏与hash双向同步、激活项唯一且共享状态一致；仅当前层响应键鼠，隐藏层响应、重复挂载或单击重复切换均失败。"},
    {"id":"AC-13","requirementId":"REQ-13","taskId":"1.9.1","required":true,"kind":"ui","sourceIds":["S1.91","S1.92","S1.93","S1.95","S1.96","S1.97","S1.98","S1.99","S2.4"],"condition":"W.tokens遍历五屏实际计算样式，对照AC-13完整纸墨矿物色值、六圈次序和三套字体；核径向暖光暗角、7度与95度帘纹、内联fractalNoise 0.82两层multiply，外纹理0。轨迹引线、河流甘特桑基、笔法章法及积墨均原生SVG/Canvas，默认重型主题、蓝紫渐变、阴影数字卡、现代左色条、后台KPI和看板0；传统排印仅按定稿例外。"},
    {"id":"AC-14","requirementId":"REQ-14","taskId":"1.9.1","required":true,"kind":"ui","sourceIds":["S1.102","S1.103","S1.104","S1.105","S1.106","S1.107","S1.108","S1.109","S1.110","S1.111","S1.112","S3.1"],"condition":"W.navigation核五固定层内容顺序、六份外置JS同批只载一次且无内联副本。逐屏首入实测尺寸、五hash双向同步、非法值回卷首，离开舆图停rAF返回恢复，重入山水重游，resize防抖重算画布槽位引线及窗口。核导航品牌、五按钮、激活色、毛玻璃，首次2.2秒提示、y=64展开不挡点击、悬停保持及移开2.2秒收起。页面收到Alt+Tab循环，截获可用]；输入框、可编辑区、组字态实按]均不切卷。"},
    {"id":"AC-15","requirementId":"REQ-15","taskId":"1.9.3","required":true,"kind":"ui","sourceIds":["S1.277"],"condition":"W.screens在同一注册Playwright套件内用真实Chromium直接加载本地静态服务实际web/index.html，先1440×900后1100×800，逐视口执行B02–B08。以受控时钟采真实帧，逐屏独立核卷首排印入场与启卷、舆图铺底变速和暂停查城、山水木牌游踪和查看器、长河双视图聚光及桑基、笔墨六栏积墨和时间条的布局、动效时序与实际交互。按候选、视口和屏幕分别登记十组结果；缺任一视口或屏幕、窄屏裁切及交互不符失败，不以AC-28汇总代替。"},
    {"id":"AC-16","requirementId":"REQ-16","taskId":"1.9.1","required":true,"kind":"ui","sourceIds":["S1.119","S1.120","S1.121","S1.122","S1.123","S1.124","S1.125","S1.126","S1.127","S1.128","S1.129","S2.4"],"condition":"W.prologue在1440×900、1100×800、901×800、900×800核2/2/2/1列、1118基准与901–1117统一缩放、窄屏可纵滚。逐测66间距60边距、双印、392×524肖像及540文字列、八层文字内容样式和0.05–0.60秒上浮22px，传统引文线按原型定稿；按钮及Enter各自进入#map，无裁切遮挡。"},
    {"id":"AC-17","requirementId":"REQ-17","taskId":"1.9.2","required":true,"kind":"ui","sourceIds":["S1.132","S1.134","S1.135","S1.136","S1.137","S1.138","S1.141","S1.142","S1.144","S1.145","S1.148","S1.150","S1.151","S1.153","S1.154","S1.157","S1.158","S1.159","S1.160","S1.163","S1.165","S1.166","S1.167","S1.168"],"condition":"W.map实测B03–04及V02–03，按AC-17逐项核2400×1400通幅古地图、滤镜、标题及340/92栏、29规范城含12重要城及半径描边、四段加权永久主线、三态青轨与16%淡入出。2999/3000ms、长短程max(1300,距离×4.7)、0–5条阅读620+430n、OFFS和分期镜头逐帧匹配。暂停后点击及拖至1907/1937/1948/1955同帧更新，滚轮0.72–2.45及左拖90px边界重绘，上海黄山全史、键盘滚动、断点继续有效。逐条核地友作世最多5条渐显、76步长及原文点击、层29贝塞尔引线控制点和端点。"},
    {"id":"AC-18","requirementId":"REQ-18","taskId":"1.9.3","required":true,"kind":"ui","sourceIds":["S1.170","S1.171","S1.173","S1.174","S1.175","S1.177","S1.178","S1.179","S1.181","S1.182","S1.183"],"condition":"W.atlas核B05、V04–05双栏宽度、18指定木牌逐一同x及悬停点击双圈、地点窗按年展示作品评述。首访曲线张力0.82、700点、5.5%笔锋、行进16.5秒、六处各停1.6秒及1秒收笔；黄山窗暂停0.22，关闭续播，隐显重游及切回有效。八类旁列12/8列dense及团扇重点样式，独立作品ID恰212且等清单，多图一次。逐点分类、单作、多图、立轴及空白关闭，键盘滚动无破图，190件失败。"},
    {"id":"AC-19","requirementId":"REQ-19","taskId":"1.9.3","required":true,"kind":"ui","sourceIds":["S1.186","S1.188","S1.189","S1.190","S1.191","S1.192","S1.194","S1.195","S1.197","S1.198","S1.199"],"condition":"W.river核B06–07、V06–08：六圈insideOut、平方根及两轮加权平滑、三层纹理和纪元刻度，295墨点及295唯一交往人物按交往峰年定位，半径与五轮排斥匹配；12卡66对交集0、连线准确。点击带和图例压暗至0.24/0.12，点卡和墨点核366px三态档案真实起止峰年、形态和直方图，返回复原。切生命线核前48排序、三标志，张善孖聚光余47行0.16，桑基按未平滑次数成比例，节点与流带悬停有值，空白复原，禁编造人物事实。"},
    {"id":"AC-20","requirementId":"REQ-20","taskId":"1.9.3","required":true,"kind":"ui","sourceIds":["S1.202","S1.204","S1.205","S1.206","S1.207","S1.208","S1.209","S1.210","S1.211","S1.212","S1.213","S2.4"],"condition":"W.brush核B08、V09及AC-20六栏三行全部尺寸文字图元，桌面高度≤900、≤1100可滚不裁切，五SVG、三注点、七热点、七墨和双画完整。默认3遍，从原图单次映射四滤镜，拖1→6→12核遍数、文案及像素均亮度严格递减，7/8/12微点0/5/25；四阶比例与双侧悬停同步。1933默认，五节点点击和Enter/Space即时切换解读光环，无缺图警告；传统2×2及文案区间遵循原型定稿。"},
    {"id":"AC-21","requirementId":"REQ-21","taskId":"1.9.4","required":true,"kind":"integration","sourceIds":["S1.220","S1.223"],"condition":"W.offline核五屏右下固定层100000书童及真实E/A双回环。页面仅同源health和ask；精确Host、来源、固定代理、无通配及任意上游，错Host400、非法来源403、65536字节受理及65537字节413、10秒超时504。断网无钥问傅雷返回真实三元组和原文切片，停A重发503并显示启动或降级提示，入口和详情可用，无白屏异常，直开不探测任意端口。"},
    {"id":"AC-22","requirementId":"REQ-22","taskId":"1.9.4","required":true,"kind":"ui","sourceIds":["S1.220","S1.221","S1.222","S1.223"],"condition":"W.assistant实测152px像素小像、3.4秒7px浮动、1.2秒气泡和4.2秒收起。Pointer Capture位移4切窗、5及21只拖，左右侧及resize时344×476窗内避不越界；七轮留2–7且心跳有效。仅有据唯一实体发彩色虚线徽标，点击傅雷进深读、北平定位北京，研究源无交往和非29城不误跳。首达上海等3100ms仍暂停，继续完整定帧3000ms，已播1000ms余2000ms，行进原断点续播，旧回调无效。"},
    {"id":"AC-23","requirementId":"REQ-23","taskId":"1.4.7","required":true,"kind":"functional","sourceIds":["S1.226","S1.227","S1.228","S1.229","S1.230","S1.231"],"condition":"Q.evidence断网输入傅雷交往、仅谱主、缺证及空问题，五类词表最长非重叠且跳过谱主，jieba BM25和本地bge各40、RRF k60取30、一跳后取8；综述首张0.579拒0.580允、次张0.629拒0.630允。按焦点、关系及年份排序三元组≤28，中位年±8背景≤4。事实逐句带年份虚岁页码，综述标画史一般认为，未载明示，不造书画名、年份、人名或引文；混版空问题拒绝，单路缺失明示降级。"},
    {"id":"AC-24","requirementId":"REQ-24","taskId":"1.9.8","required":true,"kind":"integration","sourceIds":["S1.237"],"condition":"A.results读取候选注册表和五层实际结果，逐项核输入依赖角色视口及唯一结果键，失败、缺测和物理待验分列。注入失败、失效和依赖恢复，仅选择failed、missing、stale，复用有效通过项；零容忍失败拒收。核注册指标及脚本结果可汇总至验收视图，不要求用户另交截图、日志或人工回放，不用静态审阅或无头预检冒充真机。"},
    {"id":"AC-25","requirementId":"REQ-25","taskId":"1.4.9","required":true,"kind":"nonfunctional","sourceIds":["S1.239","S1.241","S1.242","S1.243","S1.244","S1.245","S1.246","S1.247","S1.248","S1.249","S1.250","S2.3","S2.6"],"condition":"A.integrity全量逐项执行G01–10，分别计零：BOM替换符和非查询连续问号；回跳吞文越年；四表主键差重复及来源差；地点交游创作图边坏外键；别名碰撞重复标准名和首末倒挂；研究源交游社交边及早于生年减二；纬经越界、名胜居住、时段重叠、非法日期；主题混其他、他人病逝、民国及百函石函函谷误触；非自撰情感与裸字误触；重复边、悬空源目标、空端点、目标混型及创作指事件。注入单条悬空目标G10=1即失败，缺件空表未测不计零。"},
    {"id":"AC-26","requirementId":"REQ-26","taskId":"1.5.5","required":true,"kind":"nonfunctional","sourceIds":["S1.252","S1.253","S1.254","S1.255","S1.256","S1.257","S1.258","S1.260","S1.261","S1.262","S1.264","S1.265","S1.266","S2.6"],"condition":"A.gold由非抽取作者独立核五套：生卒括注覆盖≥95%，姓氏加1–3字频次≥5差集逐条处理，四上下文中≥2类缺词清零，20段末三新增均值<5，独立seed42盲抽≥50字正文30条比对冻结金标。其他交游≤15%，七主题误报逐类≤5%，高频意外主题显式纳入。另seed42盲抽全正文150事件含零边，五关系合并micro-F1≥90%，方向、门生传记、漏悼、黄金自撰零边≤15%、六类孤立、机构0地点≤5%及低谷原证逐核。单类空附报N/A，20/0/0综合100%，五类合并零分母阻断；禁同算法、换样补抽和预测回填。"},
    {"id":"AC-27","requirementId":"REQ-27","taskId":"1.8.3","required":true,"kind":"integration","sourceIds":["S1.270","S1.271","S1.272","S1.273","S1.274"],"condition":"A.contracts独立回读同批磁盘JSON、六JS、全文及清单，概览六指标逐项等上游长度；六层逐年和等年总、全期和等交游长度，按提及范围和交游动作分别复算人物两种年份及计数。旅程JSON与JS深等，91年锚点迁居两端及游历城市全部命中。画论原话行号关键子串命中100%，HTML、CSS、外置JS、作品和资产引用存在解码授权挂载100%，重复死数据0；错圈、缺城市或错行号分别失败。"},
    {"id":"AC-28","requirementId":"REQ-28","taskId":"1.9.6","required":true,"kind":"ui","sourceIds":["S1.277","S1.278","S1.279","S1.281","S1.282","S1.283","S1.284","S1.285","S1.286","S1.287","S1.289","S1.290","S1.291","S1.292","S3.1"],"condition":"W.run_views单个隔离无头Chromium直接加载E真实入口，先1440×900再1100×800逐视口跑B01–09。正常页面错误、HTTP失败、破图和外网请求0；卷首双入口及导航时序，实按]五次逐验hash唯一激活和三种编辑负例，收到Alt+Tab循环，系统拦截另记。实测舆图3秒起卷、四年点击拖跳、缩放引线与查城休眠；山水18牌和212作品、重游与查看器；六河带295点12卡零重叠、48行张善孖聚光及桑基；笔墨桌面无溢出、滑块像素、同阶及五节点；真实双服务傅雷问答、徽标直达、续播及仅停A重发503无异常。各B场景逐项独立判定。"},
    {"id":"AC-29","requirementId":"REQ-29","taskId":"1.9.6","required":true,"kind":"ui","sourceIds":["S1.295","S1.296","S1.298","S1.299","S1.300","S1.301","S1.302","S2.4"],"condition":"W.assert_visual_coverage、W.assert_rendered逐键核两视口各V01–10的卷首、舆图播放与查城、山水全景与立轴、长河、生命线、聚光、积墨对比及书童徽标共20组合的候选、尺寸、状态和轮播顺序，缺窄屏V08仅19项失败。逐态实测Range、矩形、裁切、对比、SVG矩阵端点、解码和像素，地图白条、压盖截断难读、越界断线漂移、乱码异常值破图占位、科技渐变霓虹左色条后台KPI看板各0。允许滚动与裁切分判，定稿传统排印不扩大豁免；真机物理未验单列待验。"}
  ],
  "policy": {
    "schemaVersion": 2,
    "tasks": {
      "Delivery/Batch": {"framework":"pytest","level":"acceptance","files":["tests/test_batch.py"],"acceptanceCases":{"AC-01":"A.delivery","AC-24":"A.results"}},
      "Delivery/Gates": {"framework":"pytest","level":"acceptance","files":["tests/test_checkpoint.py"],"acceptanceCases":{"AC-04":"A.gates"}},
      "Data/Chronicle": {"framework":"pytest","level":"acceptance","files":["tests/test_data_cases.py"],"acceptanceCases":{"AC-02":"D.provenance","AC-03":"D.inputs","AC-05":"D.pipeline","AC-06":"D.pages_dates","AC-07":"D.sources","AC-08":"D.people","AC-09":"D.places","AC-10":"D.themes","AC-11":"D.graph"}},
      "Retrieval/Evidence": {"framework":"pytest","level":"acceptance","files":["tests/test_api.py"],"acceptanceCases":{"AC-23":"Q.evidence"}},
      "Audit/Integrity": {"framework":"pytest","level":"acceptance","files":["tests/test_integrity.py"],"acceptanceCases":{"AC-25":"A.integrity"}},
      "Audit/Independent": {"framework":"pytest","level":"acceptance","files":["tests/test_independent.py"],"acceptanceCases":{"AC-26":"A.gold"}},
      "Audit/Contracts": {"framework":"pytest","level":"acceptance","files":["tests/test_contracts.py"],"acceptanceCases":{"AC-27":"A.contracts"}},
      "Browser/Exhibition": {"framework":"playwright","level":"acceptance","files":["tests/test_browser_shell.py","tests/test_browser_map.py","tests/test_browser_art.py","tests/test_browser_assistant.py","tests/test_browser_suite.py"],"acceptanceCases":{"AC-12":"W.shell","AC-13":"W.tokens","AC-14":"W.navigation","AC-15":"W.screens","AC-16":"W.prologue","AC-17":"W.map","AC-18":"W.atlas","AC-19":"W.river","AC-20":"W.brush","AC-21":"W.offline","AC-22":"W.assistant","AC-28":"W.run_views","AC-29":"W.assert_visual_coverage、W.assert_rendered"}}
    },
    "integrationGroups": []
  }
}
```

## 七、交付状态与排除项

[user_fact] 仅修订`test.md`，排除其他文件改动、构建、业务测试、打印验收、提交及部署。发布、注册与独立复审待回执，无运行结果不判业务通过。
