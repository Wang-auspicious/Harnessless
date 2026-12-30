---
id: digital-huangbinhong-tasks
project: digital-huangbinhong
description: 数字黄宾虹七十四项实施任务、阶段依赖与独立验收清单
type: tasks
version: 1.0.7
status: frozen
depends_on: [specs/digital-huangbinhong/spec.md@1.0.4]
updated_at: 2026-12-22T23:58:53.946Z
---

# 数字黄宾虹实施清单

## 执行约定

[user_fact] 执行PRD 1.0.1、设计1.0.2、规格1.0.4及S2.3、S2.4、S2.6、S3.1裁决。唯一主史料为 `raw_data/黄賓虹年譜黄賓虹年譜1.doc`，仅在读取步骤指定。C1评审通过后直接从原件重建。§指规格同号REQ，S指PRD来源索引，引用包含全部参数、反例和例外。

[assumption] 以下为待实施契约。路径相对项目根，生成文件相对隔离候选根。每卡标题及两条函数步骤共同定义交付目标。`scope`限定实施写范围，`generated`登记受控生成物；脚本物化的实际TXT、JS须独立落盘回读，不能用JSON替交。物化权限不足即阻断，不扩权。`&&`由宿主分解为顺序直接步骤，前步失败即停。

`core-builder`负责实现和断言自测；`qa-visual-verifier`独立执行、报告、复验和签署。元数据不授予批准权。紧凑模块自行完成，仅依赖就绪且文件互斥才并行。按§04逐阶段隔离、归档和验证恢复；禁止混批、凑数、自动提交，接口破坏退回评审。

1.7.1至1.7.7是数据投影，纳入C3前置核验；1.7.8至1.7.22是正式前端，逐卡依赖1.6.3。正式入口由CP-8串行接线。

独立验收按 `test.md` 第五、六节及 `specs/digital-huangbinhong/spec.md` 同号REQ-01至29、P-01至29、AC-01至29执行，沿用责任卡、注册函数、精确输入、边界及全部断言。

<!-- stage: S1 | name: 规格放行与可逆分页 | gate: C1 -->
## CP-1 规格放行与可逆分页

- [ ] **Task 1.1.1** 实现最小自然分页与原段还原 <!-- id:1.1.1 parent:- deps:- owner:core-builder verifier:qa-visual-verifier scope:pipeline/word_pages.py,tests/test_word_pages.py req:REQ-02,REQ-03,REQ-04,REQ-05,REQ-06 cp:cp-1.1.1 verify:python tests/test_word_pages.py -->
  - `repaginate` 只读重排 `raw_data/黄賓虹年譜黄賓虹年譜1.doc`。
  - `export_paragraphs` 求页段交集并还原原文。
  - 限制：禁宏、保存及估页。
  - 验收：AC-06页界稳定，往返差异0。

- [ ] **Task 1.1.2** 核实运行环境与文本编码 <!-- id:1.1.2 parent:- deps:1.1.1 owner:core-builder verifier:qa-visual-verifier scope:pipeline/environment.py,tests/test_environment.py req:REQ-03,REQ-05 cp:cp-1.1.2 verify:python tests/test_environment.py -->
  - `probe_environment` 核 `raw_data/黄賓虹年譜黄賓虹年譜1.doc` 及S1.307依赖。
  - `read_text`、`write_text` 往返中文样本。
  - 限制：禁改共享环境。
  - 验收：AC-05缺项阻断，输出无BOM。

- [ ] **Task 1.1.3** 实现候选隔离、激活与完整回退 <!-- id:1.1.3 parent:- deps:1.1.2 owner:core-builder verifier:qa-visual-verifier scope:pipeline/build.py,audit/gates.py,tests/test_checkpoint.py req:REQ-01,REQ-04,REQ-05,REQ-24 cp:cp-1.1.3 verify:python tests/test_checkpoint.py -->
  - `build` 隔离候选，`activate` 验齐原子切换。
  - `restore` 重启恢复A，`gates` 核阶段顺序。
  - 限制：禁混读、代签。
  - 验收：AC-04中断B后A全量摘要不变。

<!-- stage: S2 | name: 原件重建与编年数据 | gate: C2_TEXT -->
## CP-2 原件重建与编年数据

- [x] **Task 1.2.1** 构建自然页界和可逆原段负载 <!-- id:1.2.1 parent:- deps:1.1.3 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_pages.py,data/page_boundaries.json,data/paragraphs.json,tests/check_pages.py generated:data/page_boundaries.json,data/paragraphs.json req:REQ-02,REQ-03,REQ-05,REQ-06 cp:cp-1.2.1 verify:python scripts/build_pages.py && python tests/check_pages.py -->
  - `build_pages` 只读重排 `raw_data/黄賓虹年譜黄賓虹年譜1.doc`，写 `data/page_boundaries.json`、`data/paragraphs.json`；`materialize_paragraphs` 落盘目标 `data/paras_with_pages.txt`，按起页写可逆TSV。
  - `check_pages` 独立重开原件，逐文件回读两JSON及 `data/paras_with_pages.txt`，核页界、起页、跨页拼合及原文。
  - 限制：禁估页、重段及JSON替交TXT。
  - 验收：AC-06三文件齐全，逐页逐段差异0，缺一失败。

- [ ] **Task 1.2.2** 实现繁简对齐与编年日期解析 <!-- id:1.2.2 parent:- deps:1.2.1 owner:core-builder verifier:qa-visual-verifier scope:pipeline/chronology.py,tests/test_chronology.py req:REQ-05,REQ-06 cp:cp-1.2.2 verify:python tests/test_chronology.py -->
  - `simplify` 对齐原段，`split_events` 拆粘连年头。
  - `parse_date` 解析闰月、廿卅及模糊日期。
  - 限制：禁猜偏移及虚填日期。
  - 验收：AC-06无回跳，卒后补遗隔离。

- [ ] **Task 1.2.3** 实现四层来源的五级短路判别 <!-- id:1.2.3 parent:- deps:1.2.1 owner:core-builder verifier:qa-visual-verifier scope:pipeline/sources.py,tests/test_sources.py req:REQ-07 cp:cp-1.2.3 verify:python tests/test_sources.py -->
  - `classify_source` 按S1.34–38返回来源及置信度。
  - `test_sources` 核署名及50/51/150/151字边界。
  - 限制：禁裸搜谱主。
  - 验收：AC-07五级短路，逐条唯一。

- [x] **Task 1.2.4** 构建简体全文与页段对齐负载 <!-- id:1.2.4 parent:- deps:1.2.2 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_text.py,data/text_alignment.json,data/simplified_text.json,tests/check_text.py generated:data/text_alignment.json,data/simplified_text.json req:REQ-05,REQ-06 cp:cp-1.2.4 verify:python scripts/build_text.py && python tests/check_text.py -->
  - `build_text` 读 `data/paras_with_pages.txt` 及页段表，逐段繁转简，写 `data/text_alignment.json`、`data/simplified_text.json`；`materialize_simplified` 按真实页界加锚并落盘目标 `data/huangbinhong_simplified.txt`。
  - `check_text` 独立回读两JSON、页界、`data/paras_with_pages.txt` 和 `data/huangbinhong_simplified.txt`，逐锚核位置，去锚比原段转换值。
  - 限制：禁比例估锚及JSON替交全文。
  - 验收：AC-06映射与全文零差，缺件错锚失败。

- [ ] **Task 1.2.5** 构建可反查的正文事件主表 <!-- id:1.2.5 parent:- deps:1.2.4,1.2.3 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_events.py,data/hbh_events_raw.json,tests/check_events.py generated:data/hbh_events_raw.json req:REQ-02,REQ-05,REQ-06,REQ-07 cp:cp-1.2.5 verify:python scripts/build_events.py && python tests/check_events.py -->
  - `build_events` 按原段位置切正文并标来源、补遗。
  - `check_events` 由事件键反查页段及日期。
  - 限制：序言世系不入正文。
  - 验收：AC-06覆盖91年，年份回跳0。

- [ ] **Task 1.2.6** 生成逐事件来源证据表 <!-- id:1.2.6 parent:- deps:1.2.5 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_sources.py,data/hbh_source_layer.json,tests/check_sources.py generated:data/hbh_source_layer.json req:REQ-07 cp:cp-1.2.6 verify:python scripts/build_sources.py && python tests/check_sources.py -->
  - `build_sources` 逐事件写分类、置信度及命中范围。
  - `check_sources` 按键复核署名与规则。
  - 限制：禁回写事件掩差。
  - 验收：AC-07正文来源1:1，差异0。

<!-- stage: S3 | name: 人物、地理、主题与作品 | gate: C2_TABLES -->
## CP-3 人物、地理、主题与作品

- [ ] **Task 1.3.1** 实现人物归一和动作级交游抽取 <!-- id:1.3.1 parent:- deps:1.2.5,1.2.6 owner:core-builder verifier:qa-visual-verifier scope:pipeline/people.py,tests/test_people.py req:REQ-08 cp:cp-1.3.1 verify:python tests/test_people.py -->
  - `extract_mentions` 按最长别名匹配原文范围。
  - `extract_interactions` 三滤后按动作分十一类。
  - 限制：禁自由分词造人。
  - 验收：AC-08研究源、纯仿古交游0。

- [ ] **Task 1.3.2** 构建规范身份和唯一别名映射 <!-- id:1.3.2 parent:- deps:1.3.1 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_aliases.py,data/alias_map.json,tests/check_aliases.py generated:data/alias_map.json req:REQ-08 cp:cp-1.3.2 verify:python scripts/build_aliases.py && python tests/check_aliases.py -->
  - `build_aliases` 合并生卒括注、字号及21本人别名。
  - `check_aliases` 核三组异名与陈三立字号。
  - 限制：禁重键覆盖。
  - 验收：AC-08别名碰撞、丢失均0。

- [ ] **Task 1.3.3** 锁定六圈角色及跨圈证据 <!-- id:1.3.3 parent:- deps:1.3.2 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_circles.py,config/circles.json,tests/check_circles.py generated:config/circles.json req:REQ-08 cp:cp-1.3.3 verify:python scripts/build_circles.py && python tests/check_circles.py -->
  - `build_circles` 按人物锁定角色、页段及版本。
  - `check_circles` 从原证复算主圈和跨圈。
  - 限制：同事件不重复计票。
  - 验收：AC-08主圈唯一，同票按§08裁定。

- [ ] **Task 1.3.4** 构建人物画像和十一类交游表 <!-- id:1.3.4 parent:- deps:1.3.3,1.2.6 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_social.py,data/hbh_persons.json,data/hbh_interactions.json,tests/check_social.py generated:data/hbh_persons.json,data/hbh_interactions.json req:REQ-08 cp:cp-1.3.4 verify:python scripts/build_social.py && python tests/check_social.py -->
  - `build_social` 分计原文提及与核验动作画像。
  - `check_social` 复算1930提及10次、1940通信2次。
  - 限制：禁提及代交往。
  - 验收：AC-08峰年1940，其他≤15%。

- [x] **Task 1.3.5** 实现地名消歧和居所日界 <!-- id:1.3.5 parent:- deps:1.2.5 owner:core-builder verifier:qa-visual-verifier scope:pipeline/geography.py,tests/test_geography.py req:REQ-09 cp:cp-1.3.5 verify:python tests/test_geography.py -->
  - `resolve_places` 据主语与动作四分地名。
  - `anchor_at` 按迁居实日查询交界居所。
  - 限制：禁假元旦及画题推游历。
  - 验收：AC-09《黄山图》无游历边。

- [ ] **Task 1.3.6** 生成地理词典和四类地点记录 <!-- id:1.3.6 parent:- deps:1.3.5 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_locations.py,data/places.json,data/hbh_locations.json,tests/check_locations.py generated:data/places.json,data/hbh_locations.json req:REQ-09 cp:cp-1.3.6 verify:python scripts/build_locations.py && python tests/check_locations.py -->
  - `build_locations` 归并旧称并写坐标、语义及原证。
  - `check_locations` 核±6/35字及12名胜。
  - 限制：禁宁闽单字匹配。
  - 验收：AC-09坐标越界、名胜居住均0。

- [ ] **Task 1.3.7** 构建四个定居期和逐日锚点 <!-- id:1.3.7 parent:- deps:1.3.6 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_residences.py,data/hbh_residences.json,tests/check_residences.py generated:data/hbh_residences.json req:REQ-09 cp:cp-1.3.7 verify:python scripts/build_residences.py && python tests/check_residences.py -->
  - `build_residences` 按迁居原证划四期区间。
  - `check_residences` 遍历91年逐日及年度锚点。
  - 限制：未决日界不得填补。
  - 验收：AC-09无重叠缺口，交界归新居。

- [ ] **Task 1.3.8** 实现主题、创作绑定与密度算法 <!-- id:1.3.8 parent:- deps:1.2.5 owner:core-builder verifier:qa-visual-verifier scope:pipeline/themes.py,tests/test_themes.py req:REQ-10 cp:cp-1.3.8 verify:python tests/test_themes.py -->
  - `tag_topics` 核主语，`bind_creations` 绑定子句。
  - `measure_density` 计算年月密度及五年基线。
  - 限制：未知月不摊分。
  - 验收：AC-10基线10时3条799字判沉默。

- [ ] **Task 1.3.9** 全量导出并核定疾病候选 <!-- id:1.3.9 parent:- deps:1.3.8 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_health.py,audit/results/health_candidates.json,tests/check_health.py generated:audit/results/health_candidates.json req:REQ-10 cp:cp-1.3.9 verify:python scripts/build_health.py && python tests/check_health.py -->
  - `build_health` 导出全部病悼候选及页段。
  - `check_health` 逐条反查主语与裁定依据。
  - 限制：亲属单列，未决阻断。
  - 验收：AC-10他人病逝误收及漏核均0。

- [ ] **Task 1.3.10** 生成逐事件多主题表 <!-- id:1.3.10 parent:- deps:1.3.9 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_topics.py,data/hbh_topics.json,tests/check_topics.py generated:data/hbh_topics.json req:REQ-10 cp:cp-1.3.10 verify:python scripts/build_topics.py && python tests/check_topics.py -->
  - `build_topics` 据正文与病历生成十五主题及兜底。
  - `check_topics` 核主键及S1.66–69正反例。
  - 限制：其他与具体主题互斥。
  - 验收：AC-10正文1:1，负例误触0。

- [ ] **Task 1.3.11** 构建创作动作和独立作品目录 <!-- id:1.3.11 parent:- deps:1.3.8,1.3.2,1.3.6 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_creations.py,data/hbh_creations.json,data/artworks.json,tests/check_creations.py generated:data/hbh_creations.json,data/artworks.json req:REQ-02,REQ-10,REQ-18 cp:cp-1.3.11 verify:python scripts/build_creations.py && python tests/check_creations.py -->
  - `build_creations` 就近绑定2–40字题名与本人动作。
  - `check_creations` 核六类动作、六题材及关联键。
  - 限制：同作多图只计一次。
  - 验收：AC-10非本人文献误收0。

- [ ] **Task 1.3.12** 计算年月叙事密度与沉默期 <!-- id:1.3.12 parent:- deps:1.3.8 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_density.py,data/hbh_density.json,tests/check_density.py generated:data/hbh_density.json req:REQ-10 cp:cp-1.3.12 verify:python scripts/build_density.py && python tests/check_density.py -->
  - `build_density` 按年月统计事件及去锚字数。
  - `check_density` 重算91年与前五年均值。
  - 限制：禁预填沉默年。
  - 验收：AC-10低于40%且不足800字才判沉默。

<!-- stage: S4 | name: 知识图谱、离线检索与第一层核验 | gate: C2 -->
## CP-4 知识图谱、离线检索与第一层核验

- [ ] **Task 1.4.1** 实现图谱方向与语义约束 <!-- id:1.4.1 parent:- deps:1.3.4,1.3.6,1.3.7,1.3.10,1.3.11,1.2.6 owner:core-builder verifier:qa-visual-verifier scope:pipeline/graph.py,tests/test_graph.py req:REQ-11 cp:cp-1.4.1 verify:python tests/test_graph.py -->
  - `build_graph` 从原表建六类节点及九类有向边。
  - `validate_edge` 核方向、七字段及S1.79–83反例。
  - 限制：情感仅限确认自撰。
  - 验收：AC-11非法端点及误边0。

- [ ] **Task 1.4.2** 生成真实知识图谱与拒绝候选表 <!-- id:1.4.2 parent:- deps:1.4.1,1.3.12 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_graph.py,data/hbh_knowledge_graph.json,audit/results/rejected_edges.json,tests/check_graph.py generated:data/hbh_knowledge_graph.json,audit/results/rejected_edges.json req:REQ-07,REQ-08,REQ-09,REQ-11 cp:cp-1.4.2 verify:python scripts/build_graph.py && python tests/check_graph.py -->
  - `build_graph` 写同批图谱及拒绝候选理由。
  - `check_graph` 按四元键复核端点、方向及来源。
  - 限制：禁造边消除孤立。
  - 验收：AC-11悬空、重复及目标混型0。

- [ ] **Task 1.4.3** 隔离外部画史综述和年谱事实 <!-- id:1.4.3 parent:- deps:1.2.6,1.3.11 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_cards.py,data/art_history_cards.json,tests/check_cards.py generated:data/art_history_cards.json req:REQ-02,REQ-23 cp:cp-1.4.3 verify:python scripts/build_cards.py && python tests/check_cards.py -->
  - `build_cards` 单列综述出处、引文及适用范围。
  - `check_cards` 核画史标识与年谱事实差集。
  - 限制：禁综述回填图边。
  - 验收：AC-02主源唯一，综述混入0。

- [ ] **Task 1.4.4** 实现离线切片和双路索引 <!-- id:1.4.4 parent:- deps:1.4.2,1.4.3 owner:core-builder verifier:qa-visual-verifier scope:retrieval/index.py,tests/test_index.py req:REQ-05,REQ-23 cp:cp-1.4.4 verify:python tests/test_index.py -->
  - `build_index` 按事件页段建BM25、BGE及邻接索引。
  - `test_index` 断网反查切片原证与向量维度。
  - 限制：禁在线回退。
  - 验收：AC-23切片关联及版本差异0。

- [ ] **Task 1.4.5** 封装可重建的离线索引快照 <!-- id:1.4.5 parent:- deps:1.4.4 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_indexes.py,indexes/manifest.json,indexes/retrieval.json,tests/check_indexes.py generated:indexes/manifest.json,indexes/retrieval.json req:REQ-01,REQ-05,REQ-23 cp:cp-1.4.5 verify:python scripts/build_indexes.py && python tests/check_indexes.py -->
  - `build_indexes` 锁定模型、词表及索引快照。
  - `check_indexes` 断网回读清单及实体切片。
  - 限制：禁旧批补缺。
  - 验收：AC-23可复现，损坏缺件错版均拒绝。

- [ ] **Task 1.4.6** 实现混合召回与证据排序 <!-- id:1.4.6 parent:- deps:1.4.5 owner:core-builder verifier:qa-visual-verifier scope:retrieval/search.py,tests/test_search.py req:REQ-23 cp:cp-1.4.6 verify:python tests/test_search.py -->
  - `link_entities` 跳谱主，`rank_chunks` 双路各40融30。
  - `rank_triples` 按焦点、关系和年份排序。
  - 限制：禁超上下文引证。
  - 验收：AC-23一跳8，三元组≤28，背景≤4。

- [x] **Task 1.4.7** 实现本地问答协议与逐句引证 <!-- id:1.4.7 parent:- deps:1.4.6 owner:core-builder verifier:qa-visual-verifier scope:service/entry.py,service/api.py,tests/retrieval_cases.py,tests/test_api.py req:REQ-02,REQ-21,REQ-22,REQ-23 cp:cp-1.4.7 verify:python tests/test_api.py -->
  - `service/entry.py:serve_entry` 与 `service/api.py:serve` 分进程绑定127.0.0.1不同端口E/A；双端 `validate_request` 核Host端口、完整E来源及声明和分块累计长度。
  - `proxy_api` 仅转同源 `GET /api/health`、`POST /api/ask` 至固定A，重建Host；`Q.evidence` 断网无钥问傅雷核逐句引证及代理边界。
  - 限制：禁通配、指定上游和模拟成功；无来源仅静态只读及健康检查。
  - 验收：AC-21/23正常200，错Host400、非法来源403、65536受理/65537返回413、总限10秒超时取消504，仅停A返回503且E可用。

- [x] **Task 1.4.8** 绑定原件与结构化数据验收断言 <!-- id:1.4.8 parent:- deps:1.4.7,1.4.2,1.3.12,1.3.7 owner:core-builder verifier:qa-visual-verifier scope:tests/data_cases.py,tests/test_data_cases.py req:REQ-02,REQ-03,REQ-05,REQ-06,REQ-07,REQ-08,REQ-09,REQ-10,REQ-11 cp:cp-1.4.8 verify:python tests/test_data_cases.py -->
  - `D.inputs` 只读核 `raw_data/黄賓虹年譜黄賓虹年譜1.doc`。
  - `D.pages_dates` 联查两TXT及§05–11原证。
  - 限制：资源就绪后另核。
  - 验收：AC-02、03、05–11逐项定位差异。

- [x] **Task 1.4.9** 执行十组完整性逐项零违约检查 <!-- id:1.4.9 parent:- deps:1.4.8 owner:core-builder verifier:qa-visual-verifier scope:audit/integrity.py,tests/test_integrity.py req:REQ-04,REQ-24,REQ-25 cp:cp-1.4.9 verify:python tests/test_integrity.py -->
  - `check_integrity` 全量扫描G01–10各细项。
  - `A.integrity` 注入一条悬空目标核G10为1。
  - 限制：缺件空表未测不计零。
  - 验收：AC-25逐项count=0才放行。

<!-- stage: S5 | name: 独立正交复核与真实数据归档 | gate: C3 -->
## CP-5 独立正交复核与真实数据归档

### 独立抽样及质量核验

- [x] **Task 1.5.1** 冻结独立盲样与裁定规则 <!-- id:1.5.1 parent:- deps:1.4.9 owner:core-builder verifier:qa-visual-verifier scope:audit/sampling.py,tests/test_sampling.py req:REQ-04,REQ-26 cp:cp-1.5.1 verify:python tests/test_sampling.py -->
  - `freeze_sample` 各用seed=42抽30正文、150事件。
  - `blind_label` 先盲标再揭预测并独立裁异。
  - 限制：禁换样补抽。
  - 验收：AC-26样本可复现，缺裁定阻断。

- [x] **Task 1.5.2** 执行五套独立人物召回检验 <!-- id:1.5.2 parent:- deps:1.5.1 owner:core-builder verifier:qa-visual-verifier scope:audit/person_recall.py,tests/test_person_recall.py req:REQ-08,REQ-26 cp:cp-1.5.2 verify:python tests/test_person_recall.py -->
  - `person_recall` 核括注、姓氏差集及四类上下文。
  - `saturation` 算20段，`compare_blind` 比30条。
  - 限制：禁复用抽取算法。
  - 验收：AC-26覆盖≥95%，末三均值＜5。

- [x] **Task 1.5.3** 独立复算交游比例与主题误报 <!-- id:1.5.3 parent:- deps:1.5.1 owner:core-builder verifier:qa-visual-verifier scope:audit/theme_quality.py,tests/test_theme_quality.py req:REQ-08,REQ-10,REQ-26 cp:cp-1.5.3 verify:python tests/test_theme_quality.py -->
  - `theme_quality` 盲核七主题及其他交游占比。
  - `scan_priors` 查佛禅等高频遗漏。
  - 限制：禁跨类平均抵消。
  - 验收：AC-26各误报≤5%，其他≤15%。

- [x] **Task 1.5.4** 盲评五类关系和全图覆盖质量 <!-- id:1.5.4 parent:- deps:1.5.1 owner:core-builder verifier:qa-visual-verifier scope:audit/graph_quality.py,tests/test_graph_quality.py req:REQ-11,REQ-26 cp:cp-1.5.4 verify:python tests/test_graph_quality.py -->
  - `graph_quality` 合并150事件五类TP/FP/FN。
  - `audit_coverage` 核方向、孤立、漏悼和低谷。
  - 限制：空类N/A，合并零分母阻断。
  - 验收：AC-26综合F1≥90%，其余按§26。

### 同源展示数据投影

- [x] **Task 1.7.1** 实现同批展示数据投影 <!-- id:1.7.1 parent:- deps:1.4.9 owner:core-builder verifier:qa-visual-verifier scope:pipeline/publish_data.py,tests/test_publish_data.py req:REQ-05,REQ-12,REQ-14,REQ-27 cp:cp-1.7.1 verify:python tests/test_publish_data.py -->
  - `build_views` 只等1.4.9通过，读取同批C2原表、图谱、清单及第一层结果，核版本和完整性。
  - `project_views` 输出旅程、概览、标签、山水、交游、笔墨六份数据；`test_publish_data` 注入缺表、混版及标签改数。
  - 限制：C3归档前仅做数据投影，不等待原型、批准或资产，不写正式界面。
  - 验收：AC-04/27仅凭合格C2数据即可投影，第一层未过或负例命中均失败。

- [x] **Task 1.7.2** 构建九十一年旅程和城市全史 <!-- id:1.7.2 parent:- deps:1.7.1 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_journey.py,data/life_journey.json,tests/check_journey.py generated:data/life_journey.json req:REQ-09,REQ-14,REQ-17,REQ-27 cp:cp-1.7.2 verify:python scripts/build_journey.py && python tests/check_journey.py -->
  - `build_journey` 聚合居所、往返、迁居及城市全史。
  - `check_journey` 逐年核城市引用和事件键。
  - 限制：禁画题补遗入轨迹。
  - 验收：AC-17/27共91年29城，引用全命中。

- [x] **Task 1.7.3** 生成概览统计和有据编辑标签 <!-- id:1.7.3 parent:- deps:1.7.1 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_overview.py,data/overview.json,data/custom_labels.json,tests/check_overview.py generated:data/overview.json,data/custom_labels.json req:REQ-02,REQ-14,REQ-16,REQ-27 cp:cp-1.7.3 verify:python scripts/build_overview.py && python tests/check_overview.py -->
  - `build_overview` 从原表生成统计与编辑标签。
  - `check_overview` 独立复算六指标并反查引文。
  - 限制：禁标签改数。
  - 验收：AC-27各指标与源数组长度差0。

- [x] **Task 1.7.4** 构建实景首访序列和作品旁列 <!-- id:1.7.4 parent:- deps:1.7.1 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_atlas.py,data/atlas.json,tests/check_atlas.py generated:data/atlas.json req:REQ-14,REQ-18,REQ-27 cp:cp-1.7.4 verify:python scripts/build_atlas.py && python tests/check_atlas.py -->
  - `build_atlas` 据首访原证生成实景及八类作品。
  - `check_atlas` 比旁列与目录作品键集合。
  - 限制：禁画题推首访。
  - 验收：AC-18共18处212件，多图计一次。

- [x] **Task 1.7.5** 构建六圈逐年交游和人物档案 <!-- id:1.7.5 parent:- deps:1.7.1 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_river.py,data/river.json,tests/check_river.py generated:data/river.json req:REQ-08,REQ-14,REQ-19,REQ-27 cp:cp-1.7.5 verify:python scripts/build_river.py && python tests/check_river.py -->
  - `build_river` 依核验动作聚合六圈及个人档案。
  - `check_river` 复算逐年形态、峰年和前48排序。
  - 限制：仅提及者不入河。
  - 验收：AC-19/27共295人，年总守恒。

- [x] **Task 1.7.6** 生成笔墨图注、引文与变法节点 <!-- id:1.7.6 parent:- deps:1.7.1 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_brush.py,data/brush.json,tests/check_brush.py generated:data/brush.json req:REQ-02,REQ-14,REQ-20,REQ-27 cp:cp-1.7.6 verify:python scripts/build_brush.py && python tests/check_brush.py -->
  - `build_brush` 绑定双画图注、热点及五个节点。
  - `check_brush` 逐句据行号反查全文原段。
  - 限制：禁示意比例冒充实测。
  - 验收：AC-27原话命中100%，缺证阻断。

- [x] **Task 1.7.7** 统一封装六份外置展示脚本 <!-- id:1.7.7 parent:- deps:1.7.2,1.7.3,1.7.4,1.7.5,1.7.6 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_views.py,web/data/views.json,tests/check_views.py generated:web/data/views.json req:REQ-12,REQ-14,REQ-27 cp:cp-1.7.7 verify:python scripts/build_views.py && python tests/check_views.py -->
  - `build_views` 合六源JSON写 `web/data/views.json`；`materialize_views` 逐一落盘目标 `web/data/life_journey.js`、`web/data/hbh_overview_data.js`、`web/data/hbh_custom_labels.js`、`web/data/hbh_atlas_data.js`、`web/data/hbh_river_data.js`、`web/data/hbh_brush_data.js`。
  - `check_views` 独立逐文件回读六JS及JSON，对照1.7.2–6源值、版本和唯一赋值；读 `data/paras_with_pages.txt`、`data/huangbinhong_simplified.txt` 核引文。
  - 限制：禁JSON替交JS及内联副本。
  - 验收：AC-27逐份深等，缺一阻断1.5.5。

### C3数据归档

- [x] **Task 1.5.5** 汇总独立质量并锁定数据检查点 <!-- id:1.5.5 parent:- deps:1.5.2,1.5.3,1.5.4,1.7.7 owner:core-builder verifier:qa-visual-verifier scope:audit/independent.py,tests/test_independent.py req:REQ-01,REQ-04,REQ-24,REQ-25,REQ-26,REQ-27 cp:cp-1.5.5 verify:python tests/test_independent.py -->
  - `evaluate_gold` 等1.5.2、1.5.3、1.5.4及1.7.7通过，由非抽取作者独立复算G01–10、五套正交、主题交游及关系盲评。
  - `A.gold` 回读同批两TXT、六JS、原表、图谱和索引，预检展示契约，锁定金标与差异处理，恢复后逐文件核摘要。
  - 限制：禁跳过1.7.7、混版、代签及等待后续界面。
  - 验收：AC-25/26及契约预检全过才归档C3；缺件、未决或恢复失败阻断原型。

<!-- stage: S6 | name: 本地资产与前置交互原型 | gate: C4 -->
## CP-6 本地资产与前置交互原型

- [x] **Task 1.6.1** 核定本地图片来源与使用权 <!-- id:1.6.1 parent:- deps:1.5.5 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_assets.py,assets/manifest.json,tests/check_assets.py generated:assets/manifest.json req:REQ-03,REQ-13,REQ-18,REQ-19,REQ-20,REQ-22,REQ-27 cp:cp-1.6.1 verify:python scripts/build_assets.py && python tests/check_assets.py -->
  - `build_assets` 按六区登记本地图片及权利。
  - `check_assets` 逐图解码并核对象关联。
  - 限制：禁外链及未授权图片。
  - 验收：AC-03/27路径与解码成功率100%。

- [x] **Task 1.6.2** 构建可直接打开的五屏交互原型 <!-- id:1.6.2 parent:- deps:1.5.5,1.6.1 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_prototype.py,prototype/index.html,tests/check_prototype.py generated:prototype/index.html req:REQ-04,REQ-12,REQ-13,REQ-14,REQ-15,REQ-16,REQ-17,REQ-18,REQ-19,REQ-20,REQ-21,REQ-22 cp:cp-1.6.2 verify:python scripts/build_prototype.py && python tests/check_prototype.py -->
  - `build_prototype` 讨论后生成 `docs/changes/digital-huangbinhong/prototype/index.html`。
  - `check_prototype` 核交互，提交主对话迭代。
  - 限制：禁写生产代码。
  - 验收：AC-04原型可直开，S2.4待定稿。

- [x] **Task 1.6.3** 核实主对话确认的原型版本 <!-- id:1.6.3 parent:- deps:1.6.2 owner:core-builder verifier:qa-visual-verifier scope:pipeline/prototype_gate.py,tests/test_prototype_gate.py req:REQ-04,REQ-13,REQ-16,REQ-20 cp:cp-1.6.3 verify:python tests/test_prototype_gate.py -->
  - `require_confirmation` 核C3及用户明确确认版本。
  - `test_prototype_gate` 注入沉默、旧版及未定反馈。
  - 限制：禁代用户确认。
  - 验收：AC-04仅同版定稿放行15卡。

<!-- stage: S7 | name: 正式前端模块 | gate: CP-1 -->
## CP-7 正式前端模块

- [x] **Task 1.7.8** 生成统一纸墨色板与宣纸肌理 <!-- id:1.7.8 parent:- deps:1.6.3 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_paper.py,web/paper.css,tests/check_paper.py generated:web/paper.css req:REQ-12,REQ-13 cp:cp-1.7.8 verify:python scripts/build_paper.py && python tests/check_paper.py -->
  - `build_paper` 按定稿生成§13色板及字体栈。
  - `check_paper` 核7°/95°帘纹和SVG纸纹。
  - 限制：禁外纹理及看板样式。
  - 验收：AC-13色阶、字体、滤镜差异0。

- [x] **Task 1.7.9** 实现五屏单一状态与导航生命周期 <!-- id:1.7.9 parent:- deps:1.6.3,1.7.1 owner:core-builder verifier:qa-visual-verifier scope:web/store.js,tests/store.test.js req:REQ-12,REQ-14,REQ-15,REQ-22 cp:cp-1.7.9 verify:node --test tests/store.test.js -->
  - `reduce` 统一写状态，`navigate` 同步五屏hash。
  - `handleKey` 核Alt+Tab和 `]` 及三种编辑例外。
  - 限制：禁隐藏层响应。
  - 验收：AC-14激活唯一，离屏停帧。

- [x] **Task 1.7.10** 实现卷首展陈与两种启卷操作 <!-- id:1.7.10 parent:- deps:1.6.3,1.7.9,1.7.3,1.7.8 owner:core-builder verifier:qa-visual-verifier scope:web/screens/prologue.js,tests/prologue.test.js req:REQ-13,REQ-15,REQ-16 cp:cp-1.7.10 verify:node --test tests/prologue.test.js -->
  - `renderPrologue` 据概览绘肖像、双印及八层文字。
  - `openMap` 接按钮和Enter，核四宽布局。
  - 限制：禁裁切启卷入口。
  - 验收：AC-16列数2/2/2/1，均进#map。

- [x] **Task 1.7.11** 实现舆图变速时钟和跟随镜头 <!-- id:1.7.11 parent:- deps:1.6.3,1.7.9,1.7.2 owner:core-builder verifier:qa-visual-verifier scope:web/screens/map_clock.js,tests/map_clock.test.js req:REQ-15,REQ-17,REQ-22 cp:cp-1.7.11 verify:node --test tests/map_clock.test.js -->
  - `buildScenes` 按路程和记录数生成OFFS。
  - `cameraAt` 依分期及距离计算跟随变换。
  - 限制：禁等时跳年、在途缓动。
  - 验收：AC-17定帧3000ms，时长符合§17。

- [x] **Task 1.7.12** 实现城市节点和迁居往返双轨 <!-- id:1.7.12 parent:- deps:1.6.3,1.7.2,1.7.8 owner:core-builder verifier:qa-visual-verifier scope:web/screens/map_routes.js,tests/map_routes.test.js req:REQ-13,REQ-17 cp:cp-1.7.12 verify:node --test tests/map_routes.test.js -->
  - `drawCities` 依全史计数绘节点与标签。
  - `drawRoutes` 绘四段加权红线及三态青轨。
  - 限制：静默年不推进红线。
  - 验收：AC-17共29城含12重要城，轨迹留痕。

- [x] **Task 1.7.13** 实现流式年表和跨栏引线 <!-- id:1.7.13 parent:- deps:1.6.3,1.7.2,1.7.9 owner:core-builder verifier:qa-visual-verifier scope:web/screens/map_notes.js,tests/map_notes.test.js req:REQ-15,REQ-17 cp:cp-1.7.13 verify:node --test tests/map_notes.test.js -->
  - `renderNotes` 按地友作世逐显至多五条。
  - `drawLeaders` 投影城市圆心至标签中线。
  - 限制：查城清线，禁残留旧年。
  - 验收：AC-17步长76px，一条一线。

- [x] **Task 1.7.14** 整合通幅舆图与暂停探索 <!-- id:1.7.14 parent:- deps:1.6.3,1.7.11,1.7.12,1.7.13,1.7.8 owner:core-builder verifier:qa-visual-verifier scope:web/screens/map.js,tests/map.test.js req:REQ-14,REQ-15,REQ-17,REQ-22 cp:cp-1.7.14 verify:node --test tests/map.test.js -->
  - `mountMap` 通幅铺底，`seek` 同步跳年。
  - `selectCity` 暂停查全史，缩放平移重绘引线。
  - 限制：禁白条、滚轮穿透。
  - 验收：AC-17四年同步，缩放0.72–2.45。

- [x] **Task 1.7.15** 实现实景游踪曲线和六次停笔 <!-- id:1.7.15 parent:- deps:1.6.3,1.7.4,1.7.9 owner:core-builder verifier:qa-visual-verifier scope:web/screens/atlas_trail.js,tests/atlas_trail.test.js req:REQ-15,REQ-18 cp:cp-1.7.15 verify:node --test tests/atlas_trail.test.js -->
  - `buildTrail` 按首访序列采样700点生成曲线。
  - `advanceTrail` 推笔锋并在六处停笔浮注。
  - 限制：隐显不重置进度。
  - 验收：AC-18行进16.5秒，六停各1.6秒。

- [x] **Task 1.7.16** 实现十八木牌与双层作品查看器 <!-- id:1.7.16 parent:- deps:1.6.3,1.7.15,1.7.8 owner:core-builder verifier:qa-visual-verifier scope:web/screens/atlas.js,tests/atlas.test.js req:REQ-14,REQ-15,REQ-18 cp:cp-1.7.16 verify:node --test tests/atlas.test.js -->
  - `renderAtlas` 绘18竖牌及八类作品旁列。
  - `openViewer` 接黄山、分类、单作与立轴窗。
  - 限制：多图不重复计件。
  - 验收：AC-18共212件，开窗暂停0.22，闭窗续播。

- [x] **Task 1.7.17** 计算六圈河带、墨点和安全卡槽 <!-- id:1.7.17 parent:- deps:1.6.3,1.7.5,1.7.8 owner:core-builder verifier:qa-visual-verifier scope:web/screens/river_layout.js,tests/river_layout.test.js req:REQ-13,REQ-19 cp:cp-1.7.17 verify:node --test tests/river_layout.test.js -->
  - `stackRiver` 按六圈年次开方平滑堆叠。
  - `placeDots` 定位峰年，`assignSlots` 贪心占槽。
  - 限制：禁提及峰年代交往。
  - 验收：AC-19共295点，12卡66对交集0。

- [x] **Task 1.7.18** 实现四十八人生命线和桑基流量 <!-- id:1.7.18 parent:- deps:1.6.3,1.7.5 owner:core-builder verifier:qa-visual-verifier scope:web/screens/lifelines.js,tests/lifelines.test.js req:REQ-15,REQ-19 cp:cp-1.7.18 verify:node --test tests/lifelines.test.js -->
  - `buildLifelines` 按交往总次选48人绘甘特。
  - `buildFlows` 按原始形态次数绘桑基流带。
  - 限制：仅1.7.5通过仍阻断。
  - 验收：AC-19选张善孖余47行透明度0.16。

- [x] **Task 1.7.19** 联动长河双视图与三态深读栏 <!-- id:1.7.19 parent:- deps:1.6.3,1.7.17,1.7.18,1.7.9 owner:core-builder verifier:qa-visual-verifier scope:web/screens/river.js,tests/river.test.js req:REQ-14,REQ-15,REQ-19,REQ-22 cp:cp-1.7.19 verify:node --test tests/river.test.js -->
  - `selectScope` 联动双视图及全景、圈层、个人态。
  - `renderProfile` 从原交往生成档案及直方图。
  - 限制：禁编造逸闻。
  - 验收：AC-19筛圈余带0.24，余点0.12。

- [x] **Task 1.7.20** 实现积墨单次映射与墨阶联动 <!-- id:1.7.20 parent:- deps:1.6.3,1.7.6 owner:core-builder verifier:qa-visual-verifier scope:web/screens/ink.js,tests/ink.test.js req:REQ-15,REQ-20 cp:cp-1.7.20 verify:node --test tests/ink.test.js -->
  - `paintInk` 按遍数从原图单次映射四滤镜。
  - `highlightTone` 联动双画墨阶及文案。
  - 限制：仅1.7.6通过仍阻断。
  - 验收：AC-20第7/8/12遍微点0/5/25。

- [x] **Task 1.7.21** 实现六栏笔墨大报和变法时间条 <!-- id:1.7.21 parent:- deps:1.6.3,1.7.20,1.7.9,1.7.8 owner:core-builder verifier:qa-visual-verifier scope:web/screens/brush.js,tests/brush.test.js req:REQ-13,REQ-15,REQ-20 cp:cp-1.7.21 verify:node --test tests/brush.test.js -->
  - `renderBrush` 绘六栏双画、五笔七墨及热点。
  - `selectReform` 接五节点点击及Enter/Space。
  - 限制：禁隐藏裁切内容。
  - 验收：AC-20默认1933，桌面高度≤900。

- [x] **Task 1.7.22** 实现全站书童、会话与实体直达 <!-- id:1.7.22 parent:- deps:1.6.3,1.7.9,1.4.7,1.7.2,1.7.5,1.7.8 owner:core-builder verifier:qa-visual-verifier scope:web/assistant.js,tests/assistant.test.js req:REQ-21,REQ-22,REQ-23 cp:cp-1.7.22 verify:node --test tests/assistant.test.js -->
  - `moveAvatar` 判拖点，`placeDialog` 向内避让。
  - `sendQuestion` 同源问答，`renderAnswer` 发有据徽标。
  - 限制：禁直连A及旧响应覆盖。
  - 验收：AC-22位移＞4只拖，七轮留六。

<!-- stage: S8 | name: 正式入口串行接线与数据契约 | gate: CP-2 -->
## CP-8 正式入口串行接线与数据契约

- [x] **Task 1.8.1** 串行接通五屏与共享状态 <!-- id:1.8.1 parent:- deps:1.7.10,1.7.14,1.7.16,1.7.19,1.7.21,1.7.22,1.7.7,1.7.8 owner:core-builder verifier:qa-visual-verifier scope:web/app.js,tests/app.test.js req:REQ-01,REQ-12,REQ-14,REQ-15,REQ-21,REQ-22 cp:cp-1.8.1 verify:node --test tests/app.test.js -->
  - `mountApp` 串接五屏、导航、书童及resize。
  - `HBH.onMention` 按实体键直达档案或查城。
  - 限制：禁重复挂载及热区遮挡。
  - 验收：AC-12/14激活唯一，直达保留进度。

- [x] **Task 1.8.2** 生成唯一正式展厅入口 <!-- id:1.8.2 parent:- deps:1.8.1 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_entry.py,web/index.html,tests/check_entry.py generated:web/index.html req:REQ-01,REQ-12,REQ-13,REQ-14,REQ-15,REQ-21 cp:cp-1.8.2 verify:python scripts/build_entry.py && python tests/check_entry.py -->
  - `build_entry` 挂五固定层及同批六份JS。
  - `check_entry` 回读入口核本地引用和加载顺序。
  - 限制：禁替身页及内联副本。
  - 验收：AC-14各载一次，E与直开均可用。

- [x] **Task 1.8.3** 独立核验展示数据和本地资源守恒 <!-- id:1.8.3 parent:- deps:1.8.2,1.6.1,1.4.5 owner:core-builder verifier:qa-visual-verifier scope:audit/contracts.py,tests/test_contracts.py req:REQ-03,REQ-14,REQ-24,REQ-27 cp:cp-1.8.3 verify:python tests/test_contracts.py -->
  - `check_contracts` 回读JSON、六JS及两TXT复算统计。
  - `A.contracts` 核旅程、原话、逐人交游及资源。
  - 限制：禁总量掩盖错圈。
  - 验收：AC-27偏差、断链及死数据0。

<!-- stage: S9 | name: 注册验收与集成候选锁定 | gate: C5 -->
## CP-9 注册验收与集成候选锁定

以下模块交付可复用的注册验收器及其断言自测。局部命令检查判定逻辑，不另起集成浏览器批次，不替代QA独立执行。

- [x] **Task 1.9.1** 编写运行健康与导航卷首断言 <!-- id:1.9.1 parent:- deps:1.8.3 owner:core-builder verifier:qa-visual-verifier scope:tests/browser_shell.py,tests/test_browser_shell.py req:REQ-12,REQ-13,REQ-14,REQ-15,REQ-16,REQ-28 cp:cp-1.9.1 verify:python tests/test_browser_shell.py -->
  - `W.shell`、`W.tokens` 核B01五屏健康及纸墨。
  - `W.navigation`、`W.prologue` 核B02四宽与按键。
  - 限制：合成键不证明系统放行。
  - 验收：AC-12/13/14/16分判，错误0。

- [x] **Task 1.9.2** 编写舆图播放与接管断言 <!-- id:1.9.2 parent:- deps:1.8.3 owner:core-builder verifier:qa-visual-verifier scope:tests/browser_map.py,tests/test_browser_map.py req:REQ-17,REQ-22,REQ-28 cp:cp-1.9.2 verify:python tests/test_browser_map.py -->
  - `W.map` 实测B03铺底、城市及2999/3000ms帧。
  - `assert_takeover` 核B04四年跳转、查城及引线。
  - 限制：禁页面自报代测。
  - 验收：AC-17端点锁定，28城失败。

- [x] **Task 1.9.3** 编写山水、长河和笔墨交互断言 <!-- id:1.9.3 parent:- deps:1.8.3 owner:core-builder verifier:qa-visual-verifier scope:tests/browser_art.py,tests/test_browser_art.py req:REQ-15,REQ-18,REQ-19,REQ-20,REQ-28 cp:cp-1.9.3 verify:python tests/test_browser_art.py -->
  - `W.atlas`、`W.river` 核B05–07作品、卡槽及聚光。
  - `W.brush` 测像素，`W.screens` 逐屏采帧。
  - 限制：禁AC-28代逐屏断言。
  - 验收：AC-15十组齐，AC-18–20分判。

- [x] **Task 1.9.4** 编写离线问答与跨屏续播断言 <!-- id:1.9.4 parent:- deps:1.8.3,1.4.7 owner:core-builder verifier:qa-visual-verifier scope:tests/browser_assistant.py,tests/test_browser_assistant.py req:REQ-21,REQ-22,REQ-23,REQ-28 cp:cp-1.9.4 verify:python tests/test_browser_assistant.py -->
  - `W.offline` 用B09双服务问傅雷并核拒绝边界。
  - `W.assistant` 测拖点、徽标、查城续播及停A重发。
  - 限制：禁模拟成功。
  - 验收：AC-21/22停A返回503，E仍可用。

- [x] **Task 1.9.5** 建立十个画面的自动拒收断言 <!-- id:1.9.5 parent:- deps:1.9.1,1.9.2,1.9.3,1.9.4 owner:core-builder verifier:qa-visual-verifier scope:audit/visual.py,tests/test_visual.py req:REQ-13,REQ-24,REQ-29 cp:cp-1.9.5 verify:python tests/test_visual.py -->
  - `assert_rendered` 实测十态几何、对比、端点及像素。
  - `assert_visual_coverage` 核候选和双视口画面键。
  - 限制：禁跨版补缺。
  - 验收：AC-29缺窄屏V08或任一禁项即失败。

- [x] **Task 1.9.6** 汇合唯一无头浏览器注册套件 <!-- id:1.9.6 parent:- deps:1.9.5 owner:core-builder verifier:qa-visual-verifier scope:tests/browser_suite.py,tests/test_browser_suite.py req:REQ-12,REQ-13,REQ-14,REQ-15,REQ-16,REQ-17,REQ-18,REQ-19,REQ-20,REQ-21,REQ-22,REQ-28,REQ-29 cp:cp-1.9.6 verify:python tests/test_browser_suite.py -->
  - `run_views` 复用单个隔离无头Chromium 145.0.7632.6，直载E的 `web/index.html`，先1440×900后1100×800各跑B01–09及V01–V10；独立重置，联动保留。
  - `assert_visual_coverage`、`assert_rendered` 逐键核20组合及独立轮播；B02按S3.1实按 `]` 五次核hash、激活项及三种编辑负例。
  - 限制：禁第二套件、前台窗口、抢焦点、个人配置、资源管理器重开及系统打印窗口。
  - 验收：AC-28逐项通过，AC-29缺一失败；截键替代失效失败，物理未测待验。

- [x] **Task 1.9.7** 登记二十九条需求与验收输入 <!-- id:1.9.7 parent:- deps:1.9.6,1.4.8,1.4.9,1.5.5,1.8.3,1.4.7 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_registry.py,tests/registry.json,tests/check_registry.py generated:tests/registry.json req:REQ-01,REQ-02,REQ-03,REQ-04,REQ-05,REQ-06,REQ-07,REQ-08,REQ-09,REQ-10,REQ-11,REQ-12,REQ-13,REQ-14,REQ-15,REQ-16,REQ-17,REQ-18,REQ-19,REQ-20,REQ-21,REQ-22,REQ-23,REQ-24,REQ-25,REQ-26,REQ-27,REQ-28,REQ-29 cp:cp-1.9.7 verify:python scripts/build_registry.py && python tests/check_registry.py -->
  - `build_registry` 绑定同号REQ、P、AC及责任函数。
  - `check_registry` 核精确输入、依赖、视口和结果键。
  - 限制：禁局部构建对充当注册套件。
  - 验收：29项无漏绑，浏览器套件唯一。

- [x] **Task 1.9.8** 实现候选锁定与选择性后台调度 <!-- id:1.9.8 parent:- deps:1.9.7 owner:core-builder verifier:qa-visual-verifier scope:tests/batch.py,audit/delivery.py,tests/test_batch.py req:REQ-01,REQ-04,REQ-24,REQ-28,REQ-29 cp:cp-1.9.8 verify:python tests/test_batch.py -->
  - `run_candidate` 锁候选，`A.delivery` 核同批交付。
  - `A.results` 注入依赖恢复、缺测及结果失效。
  - 限制：禁重跑有效通过项。
  - 验收：AC-01/24仅选failed、missing、stale。

- [x] **Task 1.9.9** 建立五层验收判定与证据汇总 <!-- id:1.9.9 parent:- deps:1.9.8 owner:core-builder verifier:qa-visual-verifier scope:audit/acceptance.py,tests/test_acceptance.py req:REQ-01,REQ-04,REQ-24,REQ-25,REQ-26,REQ-27,REQ-28,REQ-29 cp:cp-1.9.9 verify:python tests/test_acceptance.py -->
  - `acceptance` 核五层注册结果及独立身份。
  - `summarize` 汇总指标、排除项和物理待验项。
  - 限制：禁自签及预检代真机。
  - 验收：AC-24红线、缺测及失效均不放行。

- [x] **Task 1.9.10** 封存正式集成候选并验证回退 <!-- id:1.9.10 parent:- deps:1.9.9,1.8.3,1.8.2 owner:core-builder verifier:qa-visual-verifier scope:scripts/build_candidate.py,checkpoints/C5/current/manifest.json,tests/check_candidate.py generated:checkpoints/C5/current/manifest.json req:REQ-01,REQ-04,REQ-05,REQ-24,REQ-27 cp:cp-1.9.10 verify:python scripts/build_candidate.py && python tests/check_candidate.py -->
  - `build_candidate` 锁确认版本、入口、索引及数据。
  - `check_candidate` 注入中断、错版和缺件核恢复。
  - 限制：禁验齐前激活。
  - 验收：AC-04故障回退后全量摘要一致。

<!-- stage: S10 | name: 五层独立验收与交付判定 | gate: C6 -->
## CP-10 五层独立验收与交付判定

- [x] **Task 1.10.1** 执行唯一注册批次并判定交付 <!-- id:1.10.1 parent:- deps:1.9.10 owner:core-builder verifier:qa-visual-verifier scope:tests/run_acceptance.py,tests/test_run_acceptance.py req:REQ-01,REQ-04,REQ-24,REQ-25,REQ-26,REQ-27,REQ-28,REQ-29 cp:cp-1.10.1 verify:python tests/run_acceptance.py --candidate checkpoints/C5/current/manifest.json --registry tests/registry.json --select failed,missing,stale --background -->
  - `run_acceptance` 校验参数并后台调度单批。
  - `acceptance` 由QA独立核注册结果、复验签署。
  - 限制：禁作者自签或另开批次。
  - 验收：AC-24五层必检全过才交付。

QA从项目根按1.10.1唯一命令执行，每个集成候选一个后台批次。仅据 `tests/results/<candidate>/registered.json` 判定，不要求另交截图、动作日志或人工重放。首次缺测记missing，依赖恢复转missing或stale；仅复验失败、缺失或失效项。真机色彩、物理可读性及系统截键未实测保留 `physical_pending`。

本次仅修订任务清单，由宿主编译同步关联卡。排除手工改卡、其他文件修改、实施构建、业务验收执行、提交及部署。未提供集成候选注册结果，不据此判定业务通过。

## 任务依赖

A–J对应原任务编号第二段，字母后为组内序号，如G14为1.7.14。CP为阶段汇总节点，不反向依赖。G1–G7归CP-5，G8–G22归CP-7。D9后独立复核和数据投影可在文件互斥时并行。

```mermaid
flowchart TD
A1-->A2-->A3-->B1
A1&A2&A3-->CP-1
B1-->B2&B3
B2-->B4-->B5-->B6
B3-->B5
B1&B2&B3&B4&B5&B6-->CP-2
B5&B6-->C1
C1-->C2-->C3-->C4
B6-->C4
B5-->C5&C8
C5-->C6-->C7
C8-->C9-->C10
C8&C2&C6-->C11
C8-->C12
C1&C2&C3&C4&C5&C6&C7&C8&C9&C10&C11&C12-->CP-3
C4&C6&C7&C10&C11&B6-->D1
D1&C12-->D2
B6&C11-->D3
D2&D3-->D4-->D5-->D6-->D7
D7&D2&C12&C7-->D8-->D9
D1&D2&D3&D4&D5&D6&D7&D8&D9-->CP-4
D9-->E1-->E2&E3&E4
D9-->G1
G1-->G2&G3&G4&G5&G6
G2&G3&G4&G5&G6-->G7
E2&E3&E4&G7-->E5
E1&E2&E3&E4&G1&G2&G3&G4&G5&G6&G7&E5-->CP-5
E5-->F1&F2
F1-->F2-->F3
F1&F2&F3-->CP-6
F3-->G8&G9&G10&G11&G12&G13&G14&G15&G16&G17&G18&G19&G20&G21&G22
G1-->G9
G9&G3&G8-->G10
G9&G2-->G11&G13
G2&G8-->G12
G11&G12&G13&G8-->G14
G4&G9-->G15
G15&G8-->G16
G5&G8-->G17
G5-->G18
G17&G18&G9-->G19
G6-->G20
G20&G9&G8-->G21
G9&D7&G2&G5&G8-->G22
G8&G9&G10&G11&G12&G13&G14&G15&G16&G17&G18&G19&G20&G21&G22-->CP-7
G10&G14&G16&G19&G21&G22&G7&G8-->H1-->H2
H2&F1&D5-->H3
H1&H2&H3-->CP-8
H3-->I1&I2&I3&I4
D7-->I4
I1&I2&I3&I4-->I5-->I6
I6&D8&D9&E5&H3&D7-->I7-->I8-->I9
I9&H3&H2-->I10
I1&I2&I3&I4&I5&I6&I7&I8&I9&I10-->CP-9
I10-->J1-->CP-10
```
