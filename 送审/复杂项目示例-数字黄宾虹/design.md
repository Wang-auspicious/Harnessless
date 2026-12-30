---
id: digital-huangbinhong-design
project: digital-huangbinhong
description: 数字黄宾虹年谱分页、结构化数据、知识图谱、五屏展厅、离线问答及独立验收设计
type: design
version: 1.0.2
status: frozen
depends_on: [baseline-constraints, digital-huangbinhong-proposal, digital-huangbinhong-prd]
updated_at: 2026-12-22T23:58:53.946Z
---

# 数字黄宾虹技术设计

## 一、依据与阶段边界

[user_fact] 依据 `baseline-constraints` 1.0.0、`proposal.md` 1.0.1、`prd.md` 1.0.1、S1 全量要求及 S2、S3 裁决。第一层按第 1 至第 10 组全部细项逐项判零。卷首引文传统朱砂细竖线、五笔七墨大报紧凑 2×2 文字排印保留至阶段二前置原型评审定稿。禁止后台 KPI 卡片、现代提示框左色条及通用看板套壳。

[user_fact] EV-1 至 EV-5：初始仓库仅有 `raw_data/`，无源码根、脚本、既有规格或测试，`main` 当时干净。唯一史料主源是 `raw_data/黄賓虹年譜黄賓虹年譜1.doc`。申报约 637 页、2.52 MB，保存的页数元数据为 638。两种页数均只作交叉核实。

[user_fact] `zhconv` 可用。早期自带 node、Chromium 缺失时，进程级 `PLAYWRIGHT_NODEJS_PATH` 指向系统 node，无头 Edge 仅做过 1440×900 空页预检。已有设计记录的 Playwright Chromium headless shell 145.0.7632.6 和双列缩放实测仅证明环境及最小布局可用，不代表真实分页、业务入口或 AC 通过。

[assumption] 以下路径、函数、字段和命令为拟建契约，无现有实现行号可引。年谱原段决定事实，事件连接派生表。29 城、18 处实景、212 件作品、295 颗人物墨点为独立硬断言，不从展示数量倒推史实。

### 检查点与放行

|阶段|进入条件、产物及回退|
|---|---|
|C1 规格|完成提案、PRD、设计、模块规格、`tasks.md`、任务卡和 `test.md`；逐卡明确文件、函数、依赖、责任及验证命令。Phase 1 评审通过后直接进入数据工程。|
|C2 数据|实测环境、重排原文，生成全部表、图谱、索引及第一层结果。分页失败从原件重建。|
|C3 核验|非抽取作者完成五套正交检验、关系盲评和数据契约预检。第一、二层全部通过，差异已处理，归档真实数据检查点。|
|C4 原型|仅在 C3 通过且架构就绪后讨论版式、材质、配色与交互，制作可直接打开的 `docs/changes/digital-huangbinhong/prototype/index.html`。提交主对话，按反馈迭代。|
|C5 集成|用户在主对话明确确认具体原型版本定稿后才允许编写正式前端，接入真实数据、资源和服务。沉默不算确认。|
|C6 验收|运行五层注册检查，非编码作者独立核验视觉结果。失败退回责任阶段，保留最近有效版本。|

`checkpoints/<stage>/<candidate>/` 为隔离完整根，保留同构 `data/、web/data/、indexes/`，各步只写候选。`manifest.json` 锁定输入、规则、依赖版本、全量文件相对路径及摘要、注册结果与确认依据。`activate(candidate)` 校验完整性和逐文件摘要后锁读，原子替换 `active` 清单；每次读取固定同一版本。固定输出路径仅为快照投影，切换、回退及崩溃重启均由有效清单完整恢复，逐项校验一致才开放读取。失败保留旧快照，禁止混读或局部覆盖。回退不改原件，不自动提交 Git。紧凑模块同人负责并自测；仅依赖齐备且文件互斥时并行，独立核验不得代签。

## 二、模块、接口与数据流

Python 管线从受控分页生成原段和简体全文，再切事件、构建派生表、图谱及离线索引。核验后由同一数据版本生成展厅数据。路径均相对项目根，以下产物路径在构建时相对候选根，过程材料留在工作区。

|拟建文件|主要函数接口|
|---|---|
|`pipeline/build.py`|`build(stage,inputs,config) → BuildManifest`、`activate(candidate)`、`restore(active)`|
|`pipeline/environment.py`|`probe_environment() → Environment`|
|`pipeline/word_pages.py`|`repaginate(doc,layout)`、`export_paragraphs(doc,pages)`、`verify_roundtrip(doc,paragraphs,pages)`|
|`pipeline/chronology.py`|`simplify(paragraphs,converter)`、`split_events(index)`、`parse_date(text,year)`|
|`pipeline/sources.py`|`classify_source(event) → SourceRecord`|
|`pipeline/people.py`|`build_aliases(events,reviewed)`、`extract_mentions(events,aliases)`、`extract_interactions(events,aliases)`、`profile_people(mentions,interactions,circles)`|
|`pipeline/geography.py`|`resolve_places(event,gazetteer)`、`build_residences(evidence)`、`anchor_at(date)`|
|`pipeline/themes.py`|`tag_topics(event)`、`review_health(candidates,decisions)`、`bind_creations(event)`、`measure_density(events)`|
|`pipeline/graph.py`|`build_graph(tables,rules)`、`validate_edge(edge,nodes,evidence)`|
|`retrieval/index.py`、`retrieval/search.py`|`build_index(events,graph,cards)`、`retrieve(question,history) → EvidenceBundle`|
|`service/entry.py`|`serve_entry(root,api_origin)`、`validate_request(request,listener,entry_origin)`、`proxy_api(request,api_origin)`|
|`service/api.py`|`serve()`、`health()`、`ask(request) → Answer`|
|`pipeline/publish_data.py`|`build_views(tables,graph,assets) → ViewManifest`、`build_river(interactions,people,circles)`|
|`audit/integrity.py`、`audit/independent.py`、`audit/contracts.py`|`check_integrity(root)`、`evaluate_gold(corpus,gold,outputs)`、`check_contracts(manifest)`|
|`tests/batch.py`、`tests/browser_suite.py`|`run_candidate(manifest,selected)`、`run_views(browser,entry,cases)`|

各步返回 `outputs、counts、issues、provenance`。失败退出码非零，不用旧产物填补缺项。`config/` 保存规则、词表及裁定，`audit/results/` 保留候选、排除原因和差异，`audit/gold/` 保存独立金标准。

环境探针逐项核实 PRD REQ-05 的 Python 依赖及 Word COM、字体、`jieba`、本地向量模型、浏览器和存储。外部文本用 `utf-8-sig` 容错读取，生成文本严格无 BOM UTF-8。二进制 DOC 不按文本解码。

## 三、页界与事件契约

### 可逆分页

当导出原件时，管线 SHALL 以受控 Word 重排后的自然页界为准。专用隐藏 COM 实例只读打开，禁宏、链接更新及保存。记录 Word 版本、兼容模式、字体替代、纸张、页边距和布局环境。`Repaginate()` 稳定后读取正文故事范围及各自然页起点，末页以正文结束位置封口，区分物理页序和显示页码。页眉页脚不拼入正文。退出时只关闭本次实例。

1. `data/page_boundaries.json` 记录 `document_id、layout_id、saved_pages、actual_pages、offset_unit`。页记录 `{page,display_page,word_start,word_end,raw_start,raw_end}`，段记录 `{para_id,raw_start,raw_end,fragments:[{page,start,end}]}`。区间左闭右开，显式映射 Word Range、UTF-16 位置与 Python Unicode 字符偏移，不混用字节数。
2. `data/paras_with_pages.txt` 每行 `<page>\t<raw_para>`，页为段起页。可逆转义反斜线、制表、换行及控制符。段与页区间求交得跨页片段；原段只存一次，事件不因换页重复。
3. `data/huangbinhong_simplified.txt` 按完整原段调用 `zhconv.convert(text,'zh-cn')`，可经对照后换 OpenCC `t2s`。保存繁简对齐片段、行号及锚点位置，真实页界插入 `[P_<page>]`，包括跨页段内部。变长片段不能按比例猜偏移，歧义回查原段。保留空页、序言及世系索引。
4. 全量验证页序、区间连续覆盖、跨页片段拼合等于原段、逐页还原等于 Word 原范围、去锚点全文等于逐段转换结果。反向从事件页段偏移读取原文。独立核对首页、正文首年、末页及全部页界前后。重复重排页界不稳、缺页或往返不符均阻断 C2。报告与 637、638 及约 600+ 锚点预期的差异，不强制相等。

缺精确分页能力时停止，不以元数据或纯文本估页替代。简体仅供检索展示，原文还原依赖保留的原段及映射，不尝试逆繁简转换。

### 数据表

以下文件位于 `data/`。PK 为稳定主键，FK 引用对应实体或正文事件。标识由对象类型、规范身份、原文位置及事件内序号确定，不依赖数组顺序。修订保留新旧键映射。未知值用 `null` 和原因，不虚填零值或日期。

|文件|主外键与核心字段|
|---|---|
|`hbh_events_raw.json`|PK `event_id`，FK `para_id`；`kind,year,date,date_raw,precision,calendar,leap_month,text,raw_span,page_start,page_end,line_start,line_end,source_type,posthumous_or_addendum,review_status,evidence_spans[]`|
|`hbh_source_layer.json`|PK/FK `event_id`；`source_type,confidence,rule_id,matched_span,confirmed`|
|`alias_map.json`|PK `alias`，FK `person_id`；`standard_name,origin,evidence,review_status`|
|`hbh_persons.json`|PK `person_id`，唯一 `standard_name`；`aliases,birth_year,death_year,category,is_scholar_source,circle,long_companion,cross_circle,bio_snippets,evidence[]`；提及字段 `first_mention,last_mention,total_mentions,mentionByYear`；交往字段 `firstInteraction,lastInteraction,peakYear,byYear,typeCounts,total`|
|`hbh_interactions.json`|PK `interaction_id`，唯一 `(event_id,person_id,action_id)`，FK `event_id,person_id,actor_id,recipient_id`；`action_id,year,type,circle,alias_span,action_span,context,rule_id,evidence`，仅收核验通过的交游|
|`places.json`|PK `place_id`；`name,aliases,lat,lng,scenic_only,coordinate_source,display_names`|
|`hbh_locations.json`|PK `location_id`，FK `event_id,place_id`；`year,date,raw_name,semantic_type,subject,action,span,verified,evidence`|
|`hbh_residences.json`|PK `residence_id`，FK `place_id,event_ids[]`；`period,start,end_exclusive,precision,boundary_evidence,status`|
|`hbh_topics.json`|PK/FK `event_id`；`topics[],matches[],subject_id,review_status`|
|`hbh_creations.json`|PK `creation_id`，FK `event_id,artwork_id,creator_id`；`year,action,genre,title,clause_span,evidence`|
|`artworks.json`|PK `artwork_id`；`title,year,genre,creator_id,place_ids[],event_ids[],asset_ids[],provenance,featured`，关联键均须有效|
|`hbh_density.json`|唯一 `(year,month)`，年度 `month=null`；`event_count,char_count,unknown_month_count,baseline5,silent,event_ids[]`|
|`hbh_knowledge_graph.json`|节点及边各有唯一 `id`，事件节点保留 `event_id,source_type`，实体沿用原表标识|

`content_events` 排除目录、序言、世系和年头，保留标明的补遗；`life_events` 再排除补遗和未决轨迹。密度按正文，生平轨迹按核实事件。派生证据至少含 `event_id,para_id,page,raw_start,raw_end,rule_id`，允许多段。原文、推导、外部综述分开登记。

### 抽取决策

完整规则、词表、正反例及数字按 PRD REQ-06–10 同号来源索引和对应数据模块规格执行。

- 编年：拆离页眉和粘连正文后匹配 `^公元\s*(\d{4})\s*年`，仅接受行首、≤60 字、无冒号引文、1865–1955 且单调非降的年头。保留「存考：」余文及 1912 年追述 1911 的正文。阿拉伯及中文月日含初、廿、卅、闰月，日期保留到年、月或日；季节及六七月间退至年并保存原词。晚于 1955-03-25 的补记标真，跨卒日未决不入轨迹。91 个年度槽、90 年跨度、虚岁 `year-1865+1` 与周岁分开。
- 来源：按 S1.34–38 行首规则短路。编者按语 0.95、引用文献 0.90、强自撰 0.90、来信判别、他人记述兜底 0.60。谦称看前 8 字，致信第一人称分别看 50／150 字；本人署名或符合致信条件的次级自撰 0.85，其他来信 0.60–0.85。禁裸搜谱主。事件和图谱共读唯一来源记录。
- 人物：生卒括注姓名 2–4 字，`1750≤b≤1950,b<d<b+110`。合并人工字号、21 个谱主别名，先分组查碰撞再序列化。最长非重叠匹配，保存规范人物及原文命中范围。交游排除 `event_year<birth_year-2`、研究源、古人泛称及干支；±50 字仅仿古不计交往。±100 字按 S1.50 的 11 类顺序判动作。`action_id` 绑定原段 `para_id` 及动作起止偏移，同人同动作多别名合一，共同行动逐人计，独立动作分计。
- 提及：`extract_mentions` 按正文中 `(event_id,person_id,raw_start,raw_end)` 去重，按年计入 `mentionByYear`。首末非零年份分别为 `first_mention,last_mention`，合计为 `total_mentions`。`long_companion` 须首末提及跨度≥40 年、提及≥5 且非研究源。
- 交往：`profile_people` 与 `build_river` SHALL 仅从 `hbh_interactions.json` 按 `(event_id,person_id,action_id)` 聚合。每键恰计一次，逐年计 `byYear`，逐形态计 `typeCounts`，`total=sum(byYear.values())=sum(typeCounts.values())`。首末正计数年为 `firstInteraction,lastInteraction`；`peakYear` 取交往次数最大年份，并列取最早。无交往者保留提及画像，交往三年字段为 `null`，两张交往计数表为空，`total=0`，不入长河。禁止用提及次数、图谱边数或提及首末年补交往字段。
- 圈层：`config/circles.json` 按 `person_id` 版本化记录角色、事件页段、复核人与依据。六圈顺序为书画同道、金石考古、诗文师友、出版传媒、教育弟子、政商护持。优先采用经独立核实的主圈，否则取不同证据事件数最多的圈，同数按上述顺序，缺证阻断。每人全部交游继承唯一主圈。`cross_circle` 为书画、金石、诗文任一角色有据且另有政商或社团角色证据。清单锁定版本，独立核验按原证重算两字段。
- 地理：按 S1.54 归并旧称，沪杭苏穗需 ±6 字动作，禁宁闽单字。先排题名、画派、时期、他人及转寄语境，再分通信、居住和亲历。12 处 `SCENIC_ONLY` 居留候选转游历核查，只有本人非题名且 ±35 字有亲历动作并核实才入轨迹。四期以核实迁居日划左闭右开区间，交界日归新居，首期金华、歙县分别记录。年度锚点 1907 上海、1937 北平、1948 和 1955 杭州；逐日查缺口，不虚填元旦。
- 主题：15 类多选，均未命中才用其他。民国、机构名不单独触发政治或教学；函须有 `[致寄复奉去来接]` 前缀。展览、疾病核主语，全部病历候选写 `audit/results/health_candidates.json`，逐条裁定，亲属单列。创作按 `《([^》]{2,40})》` 就近绑定本人动作子句，过滤非本人文献，动作及题材各六类。年度与月度重算事件数及去锚字数，未知月不摊分。1907 年后以此前五个完整年度均值为基线，事件数低于 40% 且字数低于 800 才标沉默。

## 四、知识图谱与离线问答

### 图谱

REQ-11 对应 `graph` 模块。节点 `events,persons,places,artworks,concepts,organizations` 含 `id,kind,label,properties,evidence[]`。概念覆盖 7 墨法、9 笔法、20 画学概念和 5 情感维度，展厅五笔只作展示子集。

边 `{id,source,target,type,year,event_id,properties}` 按 `(source,target,type,event_id)` 唯一。`properties` 保存证据范围、规则、方向依据、核实状态和相关作品或地点标识。同键合并证据，不合并不同事件。

|关系|固定方向与建边条件|
|---|---|
|`CREATED`|人物→作品，确认创作动作，目标不得是事件|
|`MENTIONS_CONCEPT`|事件→概念；情感须确认自撰及语境，禁高噪单字|
|`WROTE_TO`|写信人→收信人，核署名及称谓|
|`TRAVELED_TO`|人物→地点，仅核实的实际游历|
|`INVOLVES_ORG`|事件→机构，须有明确关联|
|`EXHIBITED_AT`|人物→机构，仅参展，不计仅任审查委员|
|`GIFTED_ARTWORK`|赠画人→受赠人，作品另存，排除不明对象及泛称|
|`MOURNED`|悼念人→被悼人物，不用「逝世」充当节点|
|`TAUGHT`|教师→门生，先排同辈前辈，再核白名单及 `bio_snippets`|

端点须存在、非空、类型单义，排除截断片段。S1.79–83 负例全部进入检查。未决边写 `audit/results/rejected_edges.json`，禁止增造节点消除孤立。

### 检索与协议

REQ-21–23 对应 `assistant`、`retrieval` 模块。`indexes/manifest.json` 绑定事件、页界、图谱、词表、模型和索引版本。切片以 `chunk_id` 连接事件、段、页、原文范围、年份和来源。`data/art_history_cards.json` 独立存 `card_id,source,citation,scope,text,review_status`，不回填年谱。

1. `link_entities` 从别名、地点、概念、机构和作品最长非重叠匹配，跳过谱主及其别名的泛化召回。
2. `rank_chunks` 用 `jieba` BM25 与本地 `BAAI/bge-small-zh-v1.5` 各取 40。名次从 1 起，RRF 求和 `Σ1/(60+rank)` 取 30，同分按稳定标识排序。
3. `expand_one_hop` 注入关联事件，去重后取 8 个切片。综述余弦阈值第一名≥0.58、第二名≥0.63。
4. `rank_triples` 按焦点实体、关系优先级、距问句年份距离排序，最多 28 条。通信、悼念、师承、赠画优先，其次社团及参展、画学、游历、创作。取中位年 ±8 年内最多 4 条背景大事。
5. `validate_claims` 逐句核实公元年份、虚岁、年谱页码、实体及引语。综述标「画史一般认为」。无据不生成，区分检索未命中与史料未载；验证失败退回证据摘录。

### 双回环服务与同源代理

`service/entry.py` 与独立 FastAPI 进程分别绑定 `127.0.0.1` 的两个不同端口。启动器记录当次分配的静态源 `E=http://127.0.0.1:<entry_port>` 与后端源 `A=http://127.0.0.1:<api_port>`，将两者传给服务。静态入口提供实际 `web/index.html` 和清单允许的本地资源。浏览器只请求同源相对路径 `/api/health`、`/api/ask`；入口按固定路径和方法转发至 A，不接受请求指定的上游，不跳转至后端地址。

- 两端在读取业务数据前 SHALL 精确校验 `Host`：入口仅接受 E 的主机及端口，后端仅接受 A 的主机及端口。代理重建上游 `Host`，保留已校验的 `Origin`，不信任客户端转发头。
- 有 `Origin` 时两端仅允许完整的 E，协议、主机与端口必须一致。无 `Origin` 仅允许静态只读请求和 `GET /api/health`；`POST /api/ask` 必须带 E。拒绝 `null`、其他端口、恶意域名、重复或畸形来源；非法 `Host` 返回 400，非法来源及跨源预检返回 403。禁止通配 Host、通配 CORS 或任意来源回显。
- 两端按实际接收字节数限制请求体为 64 KiB（65536 字节），同时检查声明长度和分块累计长度，超限返回 413，不进入检索。每次 API 请求从入口接收到获得完整响应共用 10 秒期限；超时取消上游请求并返回 504，无法连接返回 503。前端捕获超时、断连和非成功响应，不阻塞五屏及本地数据读取。

`GET /api/health` 返回状态、索引版本、检索及生成能力、原因。`POST /api/ask` 接收 `{question,history,index_version}`，返回 `{mode,answer,claims,chunks,triples,cards,background,mentions,warnings}`。事实绑定 `year,age_sui,pages,event_ids,chunk_ids,edge_ids`，综述绑定 `card_ids`。`mentions[]` 传稳定 `{type,id,display_name,claim_id}`，按规范人物或地点 ID 连接同版本长河档案或舆图城市。拒绝空问题及版本混用。模型只读本地文件，无密钥返回纯检索证据，缺一路索引明确降级。FastAPI 单独停服时入口保持运行，页面提示按当次回环配置执行 `python -m service.api`；仅直接打开静态文件时保留本地展示并提示启动入口，不向任意端口探测。

## 五、前端单源状态与关键算法

本节仅定义 C4 定稿后的实现。界面尺寸、色值、字体、文案、图例、时序和交互细项引用 `prd.md` 同号条款及 `specs/<cap>/spec.md` 对应模块。模块名为拟建职责边界。

|模块|完整参数来源|拟建入口|
|---|---|---|
|`shell`|REQ-12–15，S1.87–116、S3.1|`web/index.html`、`web/app.js`、`web/store.js`、`web/paper.css`|
|`prologue`|REQ-16，S1.118–129、S2.4|`web/screens/prologue.js`|
|`map`|REQ-17，S1.131–168|`web/screens/map.js`|
|`atlas`|REQ-18，S1.170–183|`web/screens/atlas.js`|
|`river`|REQ-19，S1.185–199|`web/screens/river.js`|
|`brush`|REQ-20，S1.201–213、S2.4|`web/screens/brush.js`|
|`assistant`|REQ-21–23，S1.217–231|`web/assistant.js`|

`build_views` 在候选根同源生成 `data/life_journey.json` 和 `web/data/` 下 `life_journey.js、hbh_overview_data.js、hbh_custom_labels.js、hbh_atlas_data.js、hbh_river_data.js、hbh_brush_data.js`，与索引一并校验后投影。外置静态赋值支持直接打开，禁止内联备份和重复供数。编辑标签不能覆盖统计。

`assets/manifest.json` 以 `asset_id` 关联 `kind,path,object_id,source,rights,width,height,status`。按 `maps、landscapes、portraits、thumbnails、artworks、avatar` 分区。只用本地相对引用和系统字体。缺图、授权未明或解码失败阻断相关验收，仅规定的人物卡可退为姓氏。

`reduce(state,action)` 是唯一状态写入口。状态含 `screen,initialized,viewport,nav` 和 `map{playhead,holdRemaining,epoch,mode,trans,cityId}`、`atlas{elapsed,visible,modal}`、`river{view,scope,personId,circle}`、`brush{passes,node}`、`assistant{position,open,history,health}`。统计与画面均由选择器推导。

`navigate(screen,payload)` 按 S1.99、109–112 同步 hash 和唯一激活项，防回环，首显测量。页面收到 Alt+Tab 或 `]` 循环切卷；输入框、可编辑区、输入法组字时禁用 `]` 切卷。离开舆图挂起动画，返回恢复原状态；重新进入山水重播，防抖处理 resize 后重算坐标、槽位和引线。

### 分屏状态机

- **卷首**：`renderPrologue(overview,labels)` 双列居中，基准宽 1118=60×2+392+66+540。视口宽 W≥1118 保持原尺寸，901–1117 双列内层统一 `zoom=W/1118`，不改逻辑尺寸；≤900 单列纵向居中，高度不足可纵向滚动。`openMap(event)` 统一按钮及 Enter，导航计时与页面输入分离。
- **舆图**：`buildScenes(journey)` 生成 `OFFS`，`frameAt(playhead)` 二分查年。普通首次播放在 1865 定帧 3000ms→行进→阅读→下一年；单程 `max(1300,dist_px×4.7)` 毫秒，年时长为单程之和加 `620+430×noteN`，其中 `noteN=0..5`。`q(a,b,bend)` 构造法向偏移二次曲线，迁居四段按核实游历次数加权留痕，静默年权重零；整段无依据则报告。`cameraAt` 驻留平滑移镜，在途关闭过渡并插值跟随。
- **舆图接管**：暂停冻结时钟和过渡；`seek` 点击或拖拽后同帧更新镜头、年份、记录及引线。`zoomAt`、`panBy` 共用变换矩阵。`selectCity` 暂停查城，按年列全史，清年度引线，滚动不穿透。书童直达优先于自动播放，递增 `epoch` 作废旧回调；首次直达上海不启动或消耗定帧，继续先退出查城，再从 1865 完整定帧 3000ms；已有进度则保留 `playhead` 与剩余定帧再续。`renderNotes` 按地友作世取至多五项，抵达逐显，阅读期补全。`drawLeaders` 投影城市圆心，地连目的地，其余连居所，按 S1.168 连接标签中线。
- **山水**：`layoutSites` 共用木牌和锚点横坐标。`buildTrail` 按核实首访年排序，Catmull-Rom 转三次曲线，张力 0.82，700 点弧长采样。`advanceTrail` 行进 16.5 秒，六处各停 1.6 秒，1 秒收笔。`openViewer` 打开地点、分类、单作或立轴，暂停并淡化游踪，关闭续播。隐显与 `resetTrail` 分离；作品按唯一标识计数。
- **长河**：`build_river` 仅输出第三节核验交往 `total>0` 的人物。`stackRiver` 按 `insideOut` 排六圈，逐年交往次数开方后用 `[1,3,5,3,1]` 归一核平滑两轮、居中堆叠。`placeDots` 按交往 `peakYear` 定位，以交往 `total` 定半径，五轮排斥，纵向推力为横向 1.6 倍。`assignSlots` 按欧氏距离贪心占用 12 槽，验证 66 对矩形无交集。`buildLifelines` 取交往总次前 48 人，依 `firstInteraction` 升、`lastInteraction` 降、`total` 降排序。`buildFlows` 用未平滑的 `typeCounts` 定桑基宽度。`selectScope` 联动全景、圈层、个人三态，个人直方图读 `byYear`，提示、排名和小评只读核验交往字段及有据传记。
- **笔墨**：`renderBrush` 用原图归一化坐标定位注点。`paintInk(source,n)` 每次从原始局部按 `t=(n-1)/11` 单次映射 S1.209 四个滤镜参数，默认 3 遍，第 8 遍起加 `(n-7)×5` 个可复测随机微点。`highlightTone` 联动两侧墨阶，`selectReform` 支持点击及 Enter／Space。比例、尺幅、绝笔及引语核出处，示意值不冒充像素统计。
- **书童**：`mountAssistant`、`moveAvatar` 用 Pointer Capture；曼哈顿位移超过 4px 锁为拖动，否则抬起开关。`placeDialog` 向内避让并钳位。`sendQuestion` 只传最近六轮，拒绝过期响应。`renderAnswer` 只用文本节点；证据与唯一可导航目标均存在才发徽标。`HBH.onMention(type,id)` 将人物定位到长河档案，地名定位到舆图暂停查城。研究源、无核验交往者及非29城仅保留有据文字并说明无对应档案，不造节点。

## 六、独立数据核验

### 第一层：十组零违约

REQ-25 对应 `integrity` 模块，完整断言为 PRD S1.241–250、S2.3。`check_integrity` MUST 对每个细项分别登记 `count==0`，失败定位文件、记录键和原文。空主表、缺文件、未执行不得记零。

|组|全量输入及分项违约计数|
|---|---|
|G01|全项目 JSON、JS、TXT、HTML：BOM；U+FFFD；非 URL 查询串连续问号|
|G02|原段与事件：年份回跳；正文误吞；超出 1865–1955|
|G03|正文、主题、来源、图谱事件：键集合对称差；重复键；来源不一致|
|G04|地点、交游、创作、图边各自的坏事件外键|
|G05|别名候选一键多义；标准名重复；首提晚于末提|
|G06|研究源进入交游或社交边；交游年份早于生年减二|
|G07|纬度超 18–53；经度超 73–135；名胜居住；居所重叠；日期格式非法|
|G08|具体主题与其他共存；他人病逝混入；民国误触；百函、石函、函谷各自误触|
|G09|情感边非确认自撰；裸单字误触|
|G10|重复边；两端分别悬空；空端点；目标混型；创作目标为事件；无据关系|

### 第二层：金标准与阈值

REQ-26 对应 `independent` 模块，执行 S1.252–266。非抽取作者不导入抽取模块、分词器或预测标签。`freeze_sample(corpus,seed,n,criteria)` 固定原文版本，按位置排序，各任务独立使用 `random.Random(42)` 无放回抽样。先冻结样本，再盲标，最后揭示预测。金标准保存样本键、页段范围、实体、主题、关系、方向、核验人及理由。分歧由另一人依据原段裁定。

1. 独立枚举同代人生卒括注，人工排噪归并。精确或经核实子串覆盖的唯一人数／黄金人数≥95%。
2. 百家姓加 1–3 字、频次≥5 的穷举差集逐条归因，漏录补词表。
3. 独立识别著作、订交、赠画、字号四类上下文，命中≥2 类的未收录者核查清零。
4. 正文顺序等分 20 段，绘累计新增人物曲线，末三段新增均值＜5 人／段。
5. 从长度≥50 字正文盲抽 30 条，输出原文、人工人物、预测差异对照表。

交游其他占比≤15%。政治、教学、通信、展览、出版、收藏、笔墨分别冻结命中样本及定向负例，逐主题误报数／抽检命中数≤5%。检查佛禅、诗词、寿辰、赈灾等高频遗漏。

另以 `seed=42` 固定盲抽 150 条正文事件，包含预测零边事件。独立标注 `WROTE_TO、CREATED、EXHIBITED_AT、MOURNED、GIFTED_ARTWORK`，按事件、方向、类型及端点匹配。逐类登记 `TP,FP,FN`，五类先分别求和，再计算 `micro-F1=2TP/(2TP+FP+FN)≥90%`。不取单类 F1 的均值。单类精确率、召回率及 F1 只作附报，各自无定义时填 `N/A` 并保留原始计数。

分别报告通信和赠画方向准确率、门生与传记一致率，清扫漏悼边。自撰黄金事件零边率≤15%；六类节点逐类报孤立率，机构孤立数为零，地点≤5%。事件≥10 且边／事件＜0.5 的年份须附史料解释。

仅强制阈值对应的指标分母为零时 SHALL 阻断该项，包括五类合并的 `2TP+FP+FN=0`。无独立阈值的附报指标分母为零仅记 `N/A`，不得按零分或满分代入。固定样本不足、金标准未裁定或低谷无依据仍不得通过。不换种子、不换样、不补抽稀有关系，不以预测回填金标准。

### 第三层：数据守恒

REQ-27 对应 `contracts` 模块，执行 S1.268–275。独立读取同一快照的磁盘负载：

- `HBH_OVERVIEW.meta.metrics` 的 `persons,interactions,locations,creations,topics,kgEdges` 分别等于上游数组长度。
- `HBH_RIVER.years` 年总和等于交游数，每年等于六层之和。按原段动作、规范人物及圈层原证独立重算逐年逐圈次数。以交游联合键逐人重算 `firstInteraction,lastInteraction,peakYear,byYear,typeCounts,total`，核对人物表与长河负载，两个计数合计均等于该人交游键数。另从提及原文范围重算 `first_mention,last_mention,total_mentions,mentionByYear`。长河人物集合恰等于核验交游人物集合。
- `life_journey.json` 与 JS 深度相等，1865–1955 恰 91 年；`anchor.place,moves.from/to,travels.place` 全命中 `cities`。
- 笔墨原话按行号回查简体全文及原段，关键子串命中 100%。扫描 HTML、CSS、外置 JS、作品及资产清单，图片相对路径存在率 100%，核实解码、授权和关联，重复死数据为零。

## 七、注册批次与视觉归档

`tests/registry.json` 逐项登记 `check_id,req_id,prd_id,ac_id,owner,function,inputs,expected,dependencies,viewport,kind`。细项、视口及画面各有结果键。每个集成候选在项目根目录运行一个后台批次，拟用唯一命令：

```powershell
python -m tests.batch --candidate checkpoints/C5/current/manifest.json --registry tests/registry.json --select failed,missing,stale --background
```

启动时将 `current` 解析并锁定到具体候选。首次必测项为 `missing`。依赖恢复时 `blocked→missing`，有失效旧结果则转 `stale`，进入下一批次；只选 `failed,missing,stale`，复用依赖未变的通过项。`physical_pending` 仅凭同候选、同视口的独立有效实测转 `passed` 或 `failed`。数据阶段仅选数据检查。

REQ-28 的 B01–B09 合为 `tests/browser_suite.py:run_views`。仅在子进程设置 `PLAYWRIGHT_NODEJS_PATH` 指向系统 node、`PLAYWRIGHT_BROWSERS_PATH` 指向项目 `.venv/ms-playwright`。`p.chromium.launch(headless=True)` 启动固定的 Playwright Chromium headless shell 145.0.7632.6，记录实际引擎及版本，缺失或不符记 `blocked`，不回退 Edge。复用一个隔离无头浏览器，按第四节启动双回环服务，从 E 直接加载实际 `web/index.html`，另核直接打开时的本地数据。B09 只启停 FastAPI，不停止静态入口。依次运行 1440×900、1100×800 全场景；独立场景重置上下文、存储、时钟、hash 及服务，关联步骤保留状态。

禁止前台窗口、抢占焦点、资源管理器重开、个人配置和调用系统打印对话框。REQ-28 不设打印功能或打印状态检查。批次结束释放专用进程。

### 场景输入

完整断言引用 PRD S1.278–292 及各屏模块。以实际 DOM、SVG、Canvas 像素、响应和受控时钟渲染帧测量，独立计算期望值。数量与源表守恒分别判定，任一不等即 `failed`，不得凑数。

|场景|精确输入与主要断言|
|---|---|
|B01|五屏及全部弹窗正常路径：控制台错误、页面异常、HTTP≥400、破图及外网请求均为零。B09 主动拒绝和停服探针独立登记预期状态，不豁免其他失败请求。|
|B02|全验 P-16、S1.111–112；卷首另测 901×800、900×800 两个边界。非编辑区实按 `]` 五次逐验 hash 和唯一激活项 map→atlas→river→brush→prologue；三种编辑态各按 `]` 均不变，另验页面收到 Alt+Tab 时循环。|
|B03|城市节点与字典规范 ID 集合相等，去重恰29、指定重要城恰12、标签无重复；1865 起卷 2999ms 静止、3000ms 定帧结束，随后行进、青线动点、记录与引线渐显。|
|B04|暂停分别点击和拖至 1907／1937／1948／1955，核上海／北平／杭州／杭州；缩放平移、上海和黄山全史、离屏返回：无旧记录、引线锁点、列表不穿透、停帧续播。|
|B05|旁列与清单独立作品 ID 集合相等且恰212，多图计一次；18 牌竖线、六次停顿、隐显重游、黄山窗、分类、单作、多图和立轴：暂停淡化、关闭续播、图片正确。|
|B06|六圈、墨点数与去重人物 ID 数各恰295，与真实交游人物逐一对应；12 卡交集零，圈层筛选、个人交往起止年、峰年、次数、直方图及返回正确。|
|B07|48 行、三标志、张善孖及桑基悬停：其余 47 行透明度 0.16，档案、排序和流量可从核验交游重算。|
|B08|积墨 1→6→12 及 7／8 边界、墨阶悬停、五节点点击及键盘：亮度递减、文案联动、桌面高度≤900、无缺图警告。|
|B09|按下述双服务探针及书童输入连续验证同源问答、来源拒绝、实体跳转、断点恢复及停服降级。|

B09 在真实双服务下执行，网络探针与界面断言共用当次 E、A 和同一候选索引，不用模拟成功响应代替：

1. 从 E 加载页面，实测 `GET /api/health` 为 200，索引版本与候选一致。断开外网、无密钥时从页面提交 `POST /api/ask`，输入 `{question:'黄宾虹晚年与傅雷的交往',history:[],index_version:健康检查返回值}`，断言 200、纯检索证据、年份、虚岁、页码及有据的人物和地名徽标。请求始终同源，不直连 A。
2. 以套件内请求客户端对 E、A 分别发送 `Origin: https://evil.example` 的相同问句及预检，断言 403 且无通配 CORS 头；另测 `Origin: null`、不同回环端口、缺失 POST 来源及错误 Host，分别按第四节拒绝。用合法 JSON 空白填充至 65536／65537 字节核验上限，后者为 413；受控延迟超过 10 秒核验超时及页面恢复。
3. 位移 4／5／21px、两侧开窗、resize、七轮：拖点互斥、仅留六轮。全量徽标目标唯一，傅雷、北平→北京可达，王伯敏、无交往者与非29城无徽标。首次直达上海等3100ms仍暂停查全史，继续完整定帧3000ms；已播1000ms再查城余2000ms，行进中查城保留原进度。
4. 仅停止 A，保留原页面和 E，重发同一傅雷问句，断言代理报告服务不可用、页面明确提示降级且无未捕获异常。切卷、打开本地详情及重新加载入口仍可用。

### 十个必检画面

REQ-29 对应 `visual` 模块，执行 S1.295–302、S2.4。为避免关键屏选样遗漏，1100×800 的关键屏集合固定为全部十态，与 1440×900 相同。两种视口分别归档 `V01,V02,V03,V04,V05,V06,V07,V08,V09,V10`，共 20 个必检组合。

|画面|渲染状态|
|---|---|
|V01|卷首全屏|
|V02|舆图起卷及播放，古地图、悬浮标题、青红双线、引线及年表|
|V03|暂停跳至 1937 或 1948，点城展开全部事件|
|V04|实景全屏，18 木牌、游踪、浮注、团扇和作品流|
|V05|黄山地点窗及立轴放大窗|
|V06|ThemeRiver 全景及 12 张不重叠肖像卡|
|V07|48 人生命线甘特及桑基图|
|V08|张善孖聚光和个人深读|
|V09|六栏笔墨大报及积墨遍数对比|
|V10|书童对话窗及可点击人物、地名徽标|

同一注册套件按 `(candidate,viewport,view_id)` 将真机截图和状态结果关联至 `tests/results/<candidate>/visual/`。`assert_visual_coverage` 对比归档键集合与两视口、十个 V 编号的笛卡尔积，逐键核验实际尺寸、状态及候选版本。重复画面、其他视口或旧候选不得补缺。任一组合缺失、失效或未核验均不得通过。

`assert_rendered(state)` 结合文字 Range、矩形交集、容器裁切、合成背景对比度、SVG 屏幕矩阵和路径端点、图片解码及 Canvas 像素判定。地图白边割裂、压盖截断、难读、越界断线、端点漂移、乱码或异常值、破图占位及禁用样式任一出现即拒收。滚动内容与意外裁切分开判断。

验收视图按两视口逐张轮播全部十态，由非编码作者独立核对并逐键登记结果。归档完整性、自动断言和独立视觉核验分别判定。无头预检不得替代真机核验，未实测的物理效果保留 `physical_pending`。

批次结论只取 `tests/results/<candidate>/registered.json`。硬性违约即失败，必检项未全部 `passed` 不放行。截图归档和轮播属于注册视觉检查，不要求用户另交截图、操作日志或人工重放。`evidence.md` 和验收视图汇总完整指标、脚本日志、真机截图、排除项及待验项。

## 八、需求、责任及 AC 索引

同号 P 引用 `prd.md` 条款。D 为 `tests/data_cases.py`，W 为唯一浏览器套件，Q 为 `tests/retrieval_cases.py`，A 为审计及批次模块。下表与前述输入表共同确定拟注册函数、精确输入和断言。

|需求／条款|责任|AC：函数、输入→断言|
|---|---|---|
|REQ-01／P-01|项目|AC-01 `A.delivery`：C5 清单、入口、索引及结果→交付齐全可溯源|
|REQ-02／P-02|规格|AC-02 `D.provenance`：事件及综述卡→唯一主源、综述隔离|
|REQ-03／P-03|资源|AC-03 `D.inputs`：指定 DOC、资产清单→实测大小、引用合规|
|REQ-04／P-04|项目|AC-04 `A.gates`：C1–C6、核验人、确认版本及 A/B 故障→顺序成立、完整恢复|
|REQ-05／P-05|数据|AC-05 `D.pipeline`：环境及产物清单→依赖、编码正确|
|REQ-06／P-06|文本|AC-06 `D.pages_dates`：页界、粘连、闰月廿日及补记→往返一致|
|REQ-07／P-07|文本|AC-07 `D.sources`：S1.34–38 及 50／150 字边界→来源置信同步|
|REQ-08／P-08|人物|AC-08 `D.people`：别名、生年、研究源、动作偏移、圈层原证及1930／1940样例→隔离、去重、提及与交往分别重算|
|REQ-09／P-09|地理|AC-09 `D.places`：居沪、赴黄山、寄北平、黄山画题→四分正确|
|REQ-10／P-10|主题|AC-10 `D.themes`：病历、作品子句及年月→全核、守恒|
|REQ-11／P-11|图谱|AC-11 `D.graph`：六类节点九类边及负例→方向合法、无误边|
|REQ-12／P-12|前端|AC-12 `W.shell`：真实入口→五层共享导航|
|REQ-13／P-13|视觉|AC-13 `W.tokens`：S1.91–99 计算样式→纸墨契约成立|
|REQ-14／P-14|前端|AC-14 `W.navigation`：B02–05、resize→同步、休眠|
|REQ-15／P-15|交互|AC-15 `W.screens`：双视口 B02–08→逐屏状态正确|
|REQ-16／P-16|卷首|AC-16 `W.prologue`：B02、V01→两种启卷及四宽布局正确|
|REQ-17／P-17|舆图|AC-17 `W.map`：B03–04、V02–03→29城含12重要城、时长及引线同步|
|REQ-18／P-18|山水|AC-18 `W.atlas`：B05、V04–05→18 牌、独立作品恰212件及查看器正确|
|REQ-19／P-19|交游|AC-19 `W.river`：B06–07、V06–08→295点、核验交往峰年、双视图及三态正确|
|REQ-20／P-20|笔墨|AC-20 `W.brush`：B08、V09→六栏、亮度与节点联动|
|REQ-21／P-21|问答|AC-21 `W.offline`：B09 双服务、断网、无密钥、恶意来源、65536／65537 字节、10秒期限及停服→同源可用、非法请求拒绝、证据或启动提示|
|REQ-22／P-22|书童|AC-22 `W.assistant`：B09、V10→拖拽、历史、唯一定位及查城续播|
|REQ-23／P-23|检索|AC-23 `Q.evidence`：傅雷、仅谱主、缺证及 0.579／0.580、0.629／0.630→召回限额和引证正确|
|REQ-24／P-24|验收|AC-24 `A.results`：注册结果、依赖恢复及独立实测→五层覆盖、正确调度、缺测不放行|
|REQ-25／P-25|独立数据|AC-25 `A.integrity`：G01–10 全量输入→每细项零违约|
|REQ-26／P-26|独立研究|AC-26 `A.gold`：原段、30 条正文、固定150事件及合并计数20／0／0、0／0／0→逐阈值达标、单类无定义附报、合并零分母阻断|
|REQ-27／P-27|集成|AC-27 `A.contracts`：JSON、六份 JS、全文、原文提及范围、交游动作键及资产→逐人逐年守恒、零偏差断链|
|REQ-28／P-28|自动化|AC-28 `W.run_views`：指定 Chromium 双视口 B01–09→全部状态成立，截键及实际用键如实登记|
|REQ-29／P-29|独立视觉|AC-29 `W.assert_visual_coverage`、`W.assert_rendered`：1440×900、1100×800 各 V01–V10→20 个组合齐全、逐张轮播独立核验、拒收缺陷零|

### 验收示例

- GIVEN 跨页段与保存页数 638，WHEN 重排页数不同，THEN 采用实测页界并逐片还原原段，登记差异。
- GIVEN 在上海画《黄山图》，WHEN 识别黄山，THEN 仅记画题，不生成 `TRAVELED_TO`。
- GIVEN 其余细项为零，WHEN 出现一条悬空目标，THEN G10 和第一层失败，仅重验失败及受影响项。
- GIVEN 28城、190件或人物数不等于295，WHEN B03、B05、B06 分项核验，THEN 对应项 `failed`，即使源表守恒也不补造或删减。
- GIVEN A 有效，WHEN B 部分写入失败并重启，THEN A 清单及全部文件摘要不变，索引与展示仍为 A。
- GIVEN 甲及其别名与乙同游，WHEN 按联合键归并，THEN 两人各计一次，分属两圈则各圈一次；同人两个独立动作计两次。
- GIVEN 某人1930年仅提及10次、1940年有两个核验通信动作，WHEN 独立重算人物画像与长河，THEN `mentionByYear[1930]=10`，`firstInteraction=lastInteraction=peakYear=1940`，`byYear[1940]=2`、`typeCounts['通信']=2`，逐年及逐形态合计各为2。若只有1930年提及则不入河。
- GIVEN 两个交往年份次数并列最高，WHEN 计算 `peakYear`，THEN 取较早的交往年份，不使用提及峰年。
- GIVEN 固定150事件中一类金标与预测均为空，其余四类合计 `TP=20,FP=0,FN=0`，WHEN 计算五类综合指标，THEN `micro-F1=40/40=100%`，综合 F1 项通过；空类别附报 `N/A` 和 `0/0/0`。若五类合并 `TP=FP=FN=0`，则该项阻断，样本不变。
- GIVEN 同候选服务阻塞，WHEN 恢复依赖，THEN 原阻塞项进入下批并登记实测结果，未变的通过项复用，物理未测项仍待验。
- GIVEN C3 已归档且已提交原型，WHEN 主对话尚未明确确认，THEN 继续修订原型，不写正式前端。
- GIVEN 当次静态源 E 与独立后端 A，WHEN B09 经 E 请求健康检查和傅雷问答，再以恶意来源提交，THEN 前两项成功，恶意请求被拒绝且响应无通配 CORS 头。
- GIVEN 仅 FastAPI 停止，WHEN 原页面重发「黄宾虹晚年与傅雷的交往」，THEN 显示降级提示，展厅继续响应。
- GIVEN 1440×900 全部十态已归档，1100×800 缺 V08，WHEN 校验候选归档键集合，THEN AC-29 不通过，不能用其他画面或桌面 V08 替代。

## 九、风险与排除项

分页、迁居日界、资产授权、作品归属、引语及墨阶比例均须实证。发现脏数据保留审计记录，修正规则后从最早失效步骤重建。数量与史料冲突提交用户裁决，不降低阈值。索引版本失配停止事实生成；破坏性接口变更先回规格评审。环境缺项报告探针结果，不改共享配置。

S3.1 要求如实记录 Windows 是否拦截 Alt+Tab 及实际用键。合成按键不能证明系统未拦截。已实测被截且 `]` 成功可通过，替代键失效则失败，未测不得通过。真机色彩、可读性及其他未实测物理效果单列待验。

本次仅修订 `docs/changes/digital-huangbinhong/design.md`。不改 PRD、模块规格或其他文件，不执行数据工程、原型、生产实现、Git 提交及部署。当前没有可据以判定本次集成验收的注册结果；上述检查与样例均为设计契约，不代表已运行或通过。