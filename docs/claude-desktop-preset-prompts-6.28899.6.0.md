# Claude Desktop 对话框：预设文字、点击行为与发送参数

**样本：Windows x64，Claude Desktop 6.28899.6.0。方法：用本机 REA 对随安装包发布的 JavaScript 做静态分析，再按成员读取原文、核对文案和参数。** 本文所说的“发送”指客户端调用发送函数；没有用真实账户点击按钮、发送消息或抓包。下列英文是随包文案，不是报告作者从中文反译的。

## 1. 先分清你看到的是哪一种提示

| 看到的位置 | 举例 | 点击或按键后的结果 | 文案来源 |
|---|---|---|---|
| 新手引导的开场卡片 | `Review my codebase for bugs` | Chat 分支用短标题命名会话，以另一段长文作首条消息；也可按条件转 Code 或 Cowork | 随包目录，见附录 A–C |
| Code 对话结束后的下一步按钮 | `Fix CI`、`Commit changes`，或本轮生成的简短回复 | 普通点击可直接发送；Ctrl/⌘ 或部分截断显示场景改为预填；应用命令另行处理 | 固定规则文案 **或** 本轮回复标签，见第 3 节 |
| Code 输入框里的灰色续写 | 已空的编辑器里出现一句建议 | Tab / 向前箭头接受到草稿；尚未接受时，Enter 不是“替我发送灰字” | 会话事件的 `suggestion`，见第 4 节 |
| 普通 Chat 回复内的提示卡 | `Try this`、带标题的任务格 | 普通卡片可只填入；某些图文卡判断后直接发送 | 卡片数据自带 `prompt`，见第 5 节 |

例如，Code 中 **`Commit changes` → `Commit the working tree changes with a sensible message.`**，而开场卡片 **`Speed up CI`** 对应的是一整段只读检查要求，结尾还区分“没有 CI 配置”和“没有项目”。两者都不能通过复制按钮标签来还原。519 是三个**引导目录**的记录数（416 + 3 + 100），不是整款应用只有 519 种可能的提示。

## 2. 新手引导：从标题还原完整的首条消息

### 分类卡片的三个英文模板

定位：`c6056b962-CBXCQHea.js`，`ea / ta`（约 @8180–9660）。先本地化条目标题，再用 `title[0].toLowerCase() + title.slice(1)` 作为 `{prompt}`；没有把整句小写，也没有剥掉末尾标点。模板本身也通过本地化函数处理。以下两个段落之间各有一个空行。

**默认模板 · `vBHwX7PIEy`**

```text
Hi Claude! I’m new here. Could you {prompt}? If you need more information from me, ask me 1-2 key questions right away. If you think I should give you more context or upload anything to help you do a better job, let me know.

If it makes sense, create something we can look at together—like a visual, a checklist, or something interactive. Thanks for your help!
```

**Drive、Calendar、Gmail · `5pWN++olkD`**

```text
Hey Claude, could you {prompt}? Use any connector that would be helpful, and get started once you’ve gathered enough info.

If it makes sense, create something we can look at together—like a visual, a checklist, or something interactive.
```

**Research · `zee9qhSa6S`**

```text
Hey Claude, could you help me {prompt}? Start researching right away, and use any tools you think would help. Let me know if you need any other context.

If it makes sense, create something we can look at together—like a visual, a checklist, or something interactive.
```

例如编号 `2339` 显示 `Summarize my top projects this quarter`，第一句实际是 `Hey Claude, could you summarize my top projects this quarter?`，后面仍带连接器提示和第二段。附录 B 的 `9101–9103` 直接取 `expanded`；附录 C 把 `title` 和 `prompt` 分别本地化，不作这次模板替换。

### 选哪三条

- **分类卡片**：`xc` 排除 `claudes_choice`，按所选主题取候选。精选 ID：coding `1989,1990,2002`；learning `2079,2077,2078`；writing `2047,2046,2043`；business `2123,2133,2127`；design `2184,2166,2185`；life `2225,2218,2220`。`wondrous_creek` 取 writing `2068,2070` 和 learning `2088`。无精选列表时取该类别全部条目。按 `类别 ID + '_' + 本地化标题` 去重，洗牌，再 `slice(0,3)`。因此附录 A 并不是某个用户一次能点到的 416 张卡。
- **洗牌**：`Fc` 在组件中保存一次 `Math.random()*2**32` 的种子。`c644c45fc-D2ZGGxI-.js` 将种子转为 uint32，每次加 `1831565813` 并混合，除以 `4294967296`；用结果做 Fisher–Yates 洗牌。专用开发者分支直接按 `la` 的顺序返回三项，不走洗牌。
- **职业卡片**：`Ds[role ?? 'Other']` 经 `Nr(..., seed).slice(0,3)`。企业引导 `Xc` 传入 `account?.uuid ?? ''` 作为种子；不是读取聊天历史。`cb299450b-DHhbFiQT.js` 以 `2166136261` 起步，用 `imul(31,h)+charCode` 折叠种子，再用 `73244475` 混合后洗牌。若出错，洗牌函数返回原数组。
- **实验文案**：还存在只写文案 key 的分支。例如 `harmonic_kazoo_1/2/3` 取 `kxwogd/e/f` 并套默认模板；另有标题 `xh1ciy` 与正文 `19zb9mo`、`18gt96d`、`1x6rwd0` 的组合。代码会先判断词条是否可用；未将这些 key 猜译成正文。

### 点选后发往哪里

在 `Fc`（@216668 起），点击先记 `extended_onboarding.example_prompts.chip_clicked`，参数为 `category_id`、`prompt_id`，再调用 `routeChip({id:String(prompt.id), title, expandedPrompt, category})`。`expandedPrompt` 优先已有长文，否则由 `ta` 展开。`category` 在这条调用中仅对 `coding_development` 写 `"coding"`，其他为 `undefined`。`Fs`（@168500 附近）阻止重复导航，并根据桌面能力、入口状态决定目的地。

| 分支 | 实际参数 / 状态转移 |
|---|---|
| Chat | `conversationUuidOverride` 取新生成的 ID；`name=title`；`prompt=expandedPrompt`；`attachments=[]`、`files=[]`、`syncSources=[]`；`skipNavigation=true`；`createEntryPoint="onboarding_chip"`；`c3MaySendParked` 在相应条件成立时取配置，否则 `undefined`。随后导航 `/chat/{uuid}`。这些是**建会话函数入参**，不是完整 HTTP 请求体。 |
| Code | 地址是 `/epitaxy` 或 `/code`，附 `?prompt=` 加 `encodeURIComponent(expandedPrompt)`。单凭导航不能说“Code 已提交”；`wondrous_creek` 还存在只导航、不带 prompt 的分支。 |
| Cowork | 先暂存 `{prompt:expandedPrompt,title,source:"onboarding_chip"}`。消费者要求状态是 `staged`：禁用时清除，延后或路由不匹配时等待，VM 下载错误且非 host-loop 时清除；否则标为 firing，传 `prompt/title`、空文件夹和空项目选择、`onDraftHandBack`。结束时仅清理同一份待发送对象。见 `c62135ccf-aLkfCcoY.js` @3600 起。 |

另记 `claudeai.onboarding.chip_routed`：`chip_id`、`category`（`coding` 或 `null`）、`destination`（路由策略）、`target`（实际选中的 `chat/ccd/cowork`）。埋点与用户消息是两份不同的数据。

## 3. Code 回合末：按钮标签、发送原文与动作

`c25f560cb-BEJlEmqM.js` 的规则表 `j` 决定候选，`K/u` 供显示，`q` 供发送，`Ae` 最终取词。以下是该表中七项明确给出英文正文的规则；`create_pr` 首选命令，仅在缺少对应命令且允许回退时走发送路径。表内文字是样本文案，不是让读者执行这些操作。

| 规则 | 英文按钮 | 普通英文发送正文 | 主要触发条件（另受显示状态限制） |
|---|---|---|---|
| `commit` | Commit changes | Commit the working tree changes with a sensible message. | 工作树脏、本轮写过文件且未提交、非 `treeIsWrittenRepo`、已有忽略次数状态 |
| `verify` | Verify the changes | Verify the changes you made actually work. | 已确认改动或工作树脏；无 PR 或草稿 PR；上次写入后未验证；本地还须本轮写过文件 |
| `create_pr` | Create PR | Create a pull request for these changes. | 无 PR、有改动、有 remote，未标为在基础分支、分支未推送或另处交付；本地还须满足写入、提交或验证条件 |
| `resolve_conflicts` | Fix merge conflicts | Merge the base branch into this branch and resolve the conflicts. | PR 打开或草稿、有冲突且 Auto-fix 未监看 |
| `fix_ci` | Fix CI | CI is failing on the PR. Find out why, fix it, and push. | PR 打开或草稿、CI 失败且 Auto-fix 未监看 |
| `address_comments` | Address comments | Address the open review comments on the PR, then push the changes. | PR 打开或草稿、`reviewDecision=CHANGES_REQUESTED`、Auto-fix 未监看 |
| `merge` | Merge it | The PR is approved and green. Merge it. | PR 打开、在 GitHub、已批准、CI 绿、无冲突，且不是已满足自动合并的情形 |

- **冲突正文特例**：若有 `conflictPr`，客户端优先构造 `PR #<number> (<url>) has merge conflicts with its base branch. Merge the base branch in, resolve the conflicts, and push.`。无 URL 则省括号，无有效正安全整数编号则用 `This pull request`。该文本须通过本地检查，否则回到普通文案。
- **其他五类规则**：`correct_slash_command`、`reconnect_connector`、`archive`、`new_session` 为应用命令，不应强行给它们填一段 prompt。`abundant_waffle` 是 send 类型，由 `waffleOffered` 和 `lastTurnWaffled` 决定，标签和正文分别查 key `dbw0q8`、`qxk14n`；未在本次核查的本地 `en-US` 词表中命中，不能把 key 当发送词。
- **数量与去重**：规则候选按表顺序过滤；稳定规则列表补新项至 3。与本轮模型给的回复并排时另有 `.slice(0,4)` 的分支，故“最多三个”不能泛用于所有行。会话正在响应时规则计算返回空数组。`commit/create_pr/verify` 的连续忽略门槛是 3，`resolve_conflicts/fix_ci/address_comments/merge` 是 1；不是超时秒数。
- **本轮生成的回复**：`cac57de41-C_2Dz0RV.js` @1111006 附近的 `t4` 检查 `label` 和可选 `message`，产出 `{key:'wrap:'+label,source:'model',kind:'send',text:处理后的label}`。**这条构造路径没有把 `message` 赋给 `sendText`**。随后 `Ae` 对 model 分支用 `sendText ?? text ?? ''`；因此不能声称总是另发一段隐藏长消息。标签经过字符处理，不能保证与输入逐字节相同。
- **按键或鼠标如何决定行为**：`ccc416cfd-IvfLjyU6.js` @55832 的 `aa` 先判断 `kind==='command'`；其余若 `loadsOnPlainClick || metaKey || ctrlKey` 则 `prefill`，否则 `send`。`loadsOnPlainClick` 可来自模型回复预填模式，或标签被截断且满足布局/交互条件。`c8abb834a-CHwiGwRv.js` @13900 附近：预填用 `setText` 并聚焦，不覆盖已有草稿和 Bash 模式；若已有相同文字则只聚焦。直接发送用 `sendWithOutcome({ref:sessionRef,text:resolvedText,uuid:crypto.randomUUID(), ...条件成立才带{textNotTyped:true}})`，来源传 `flint`。命令走 runner，不是模拟按 Enter。

## 4. Code 输入框灰字：建议不是草稿

| 阶段 | 可定位的实现和参数 |
|---|---|
| 输入 | `c06cf64bb-S1SEvHUX.js` @189462：会话事件 `kind==='prompt_suggestion'`，将 `Ze(event.suggestion)` 写入 `promptSuggestion`。历史回填自尾向前找，遇到有效用户回合即停；只有当前无建议、无待处理回合时才补入。新本地回合开始时清空。 |
| 文本检查 | `shared-206-DmJmFrn0.js` @327485：要求字符串且原始 JS `.length ≤ 262144`。用 NFC + `trim()` 的副本检查空白、命令样式前缀等，并对原文作额外检查；接受时返回**原文**而非副本，失败得 `null`。 |
| 显示 | `c5259f582-C--kx-wE.js` @223556 附近：需有建议、无文本、无附件、非 Bash 模式、非等待写入的听写状态、无 `boxLine`。上层还会按响应、overlay、回合卡等状态抑制。显示时隐藏普通 placeholder，用 `aria-hidden` 的 `data-prompt-suggestion-ghost` 覆盖层画灰字。 |
| 接受 | 同模块 @224876–225179：空编辑器才处理无 Shift/Meta/Ctrl/Alt 的 Tab 或向前箭头（LTR 为右、RTL 为左）；阻止默认事件，`setContent(...,{emitUpdate:true})`，`parseLists:false`，`focus('end')`，随即返回。此步不发送。 |
| 提交 | 同模块 @214018、229050：发送方读编辑器当时的正文和附件，空正文无附件会提前返回。用户接受后可以修改；提交按配置的 Enter 或组合键，不是重新拿最初的 suggestion。 |
| 埋点 | `claudeai.desktop.code.prompt_suggestion.shown`：`session_type, suggestion_length`。`...accepted` 另带 `accept_method`（`tab` 或 `arrow_right`，RTL 左箭头也记后者）、`time_to_accept_ms=Math.round(performance.now()-shownAtMs)`。事件记长度而非正文；JS `.length` 是 UTF-16 码元数。普通消息提交另记 `claudeai.code.message.submitted`。 |

## 5. 聊天内、插件页和 Cowork 的其他入口

**普通 Chat 的发送型建议。** `c04a1223c-DVf1fCeh.js` @520030：回调默认为 `sendSource='suggestion_chip'`；通过忙碌等检查后调用 `onSend({prompt:e,attachments:[],files:[],syncSources:[],rethrowErrors:true,suppressPromptRecovery:true,parent_message_uuid:Vo(),modelOverride:t,sendSource:i})`。例如紧接的回调传入本地化 `Continue`（`ce889e179-EaJtYDSW.js`，key `acrOozm08x`）及调用方的模型参数。`modelOverride` 不是给所有卡片固定设置某一个模型。

**消息内卡片。** `c8b8ab6de-C2m8wWRR.js` @1381 起把 `title/description/prompt/art_label` 分别交给参数为 `120/240/4000/30` 的解析器；标题和正文缺一即丢弃。`items` 和 `alternate_items` 各只看前 24 条，过滤后取前 12 条。普通标题点击记 `prefill` 并调 `fillComposer(tile.prompt)`；图文版 `Try this` 把 `prompt,index` 交给 `sendOrFill`，取其返回的 `mode` 埋点。`cd90be25e-rpXvSEtw.js` 中这两个分支分别设置编辑器并聚焦，或调用 `sendTransparentMessage(text,{userComposedTurn:true,suppressPromptRecovery:false,unreviewed:true})`。只读模式不显示可点的普通标题链接。不能把 `Try this` 三个字当正文，也不能说所有 `Try this` 都会立即发送。

**插件起始句。** `cda49a95b-CqtwidDE.js` @2460–4000：`GeneratePluginStarterPrompt` 的客户端入参为 `organizationUuid, pluginId, skillName?`。未选组织，或显式传入但 trim 后为空的 skill，不发起生成。客户端将请求与 **2500 ms** 计时器竞速，这不证明服务端在 2.5 秒时取消。响应提取 `starterPrompt / source / skillName / skillPrompt / skillPromptSource / skillChoice`；来源映射 `generated/prewritten/null`，选择映射 `setup/only/picked/null`；区分 `timedOut` 与 `failed`。客户端能还原规则，不能从它推回某次未发生的 RPC 的正文。

**Cowork 的 Live Artifact 空状态。** `cc4cd7497-B0H81s1Y.js` @16600–20050：按连接器名匹配后取前 4 条，`generic` 不要求匹配。点击传 `{prompt, title, requiresLocalSession:!x, draftSelections:{selectedFolders:[],selectedProjectUuids:new Set()}}`，另记 `claude.cowork.live_artifact.starter_chip_clicked` 与 `chip_id`。

| 显示标签 | 随包英文正文 |
|---|---|
| Open Linear issues | Create a live artifact that tracks my open Linear issues, grouped by project and priority. |
| GitHub review queue | Create a live artifact showing GitHub pull requests waiting on my review, with age and CI status. |
| Today’s Slack mentions | Create a live artifact that shows my Slack mentions and DMs from today, with a one-line summary of each thread. |
| Week at a glance | Create a week-at-a-glance live artifact from my calendar with a short summary for each day. |
| Unread email digest | Create a live artifact for inbox triage from my unread emails, with action items pulled out and grouped by sender. |
| What needs my attention | Create a live artifact showing what needs my attention today across my connected tools, and keep it updated. |

### 回复下方的「从上一条回答生成文件」

这一组有明确的标签、完整用户消息和出现阈值。`cc1aae219-DxWzxIKS.js` @174375–177932 负责判断与点击；`c29a41f40-DcsArUsJ.js` 提供文案。点击传 `onSendPromptMessage(本地化正文, undefined, 回调, 'document_chip')`，与通用 `suggestion_chip` 来源不同。

| 显示标签 | 实际发送词 | 正文 key |
|---|---|---|
| Create a spreadsheet | Create a spreadsheet from your last answer. | `cW3iVyniPU` |
| Create a Word document | Create a Word document from your last answer. | `Bzp/GKu0C/` |
| Create a doc | Create a Claude Doc from your last answer. | `+UUU0Qi+dV` |

带语言标签的代码围栏或已交付文件会让此分类器直接返回空。文档候选须至少 2 个标题且有 150 个正文词；表格候选须至少 3 个数据行、2 列。两者都满足时，最大合格表格的数据行数大于等于段落数选表格，否则选文档。`claude_doc` 状态决定文档分支用 Claude Doc 还是 Word 文案。这些是候选条件，最终是否显示另受资格、可用性和当前会话状态控制。

**线程回复按钮另有来源**：`c10f0af0c-B93qzubL.js` @855805 起在 `server_notice` 中读取 `kind='suggested_replies'` 且 `root` 对应当前帖子的 `answers[]`，可选 `icons[]` 须与答案等长。原帖编辑时间晚于建议则不显示；有效答案要非空，每条至多 40 个 Unicode 码点，按 NFC 去重、各项检查通过后取前 5 条。这不是 5 条固定随包文案。

**目录的可见性**：`c6056b962-CBXCQHea.js` 除文案表外还有字段：`life_stuff.validAccountTiers=['free','claude_pro','claude_max']`，`career_chat.validAccountTiers=['raven']`；`drive/calendar/gmail` 各有 `isHidden:true`。目录存在并不证明当前账户能在默认页面看到。

**研究建议**：显示 `Start research`，不是原样发送该标签。`cc1aae219-DxWzxIKS.js` @304170 起先尝试为研究启用网页搜索（20 秒超时）；若当前叶节点已变则放弃。通过后调用 `sendTransparentMessage("Start the research",{compassSuggestionAccept:{parentMessageUuid:规范化后的消息ID}})`。动态的建议理由显示在卡片里，并不替换这条固定发送词。

**网页搜索建议**：`Turn on web search` 除了改设置，还可能发一条固定消息。`cce0e230e-CmewbDME.js` @3350–5400：先 `toggleSearchToolAsync('enabled_web_search',true,{signal:AbortSignal.timeout(20000)})`；写入异常且缓存也未开启时走 `write_failed`，等待确认超时（10000 ms）走 `unconfirmed`。若当前叶节点不是这条建议的消息则 `skipped`；到达发送分支才传 `"I've turned on web search. Please retry now."` 和 `{redeliverOnFailure:true}`。因此仅知道用户点了这个按钮，不能断言该句已经投递。

## 6. 普通 Chat 最终提交了哪些参数？

从卡片到模型之间至少有三层：组件调用 `onSend`；Chat 构造 completion body；服务端接收后才决定如何执行。下表是**前两层**的静态结果。普通追加路径没有写 `preset_id` 来代表整条提示，发送函数已拿到展开后的 `prompt`。也不能把 Claude 的公开 Messages API 请求示例套到这里。

| 字段或条件 | 已核对的客户端行为 |
|---|---|
| `prompt` | `Ym` 取 `quoteSend?.prompt ?? prompt`；无引用覆盖时就是上游传来的文字。`name` 是新会话标题，不是替换该字段的短句。 |
| `timezone`、`locale` | 取当前时区、UI locale；不在支持清单的 locale 回退 `en-US`。不是将所有正文强制翻译成英文。 |
| `parent_message_uuid` | 取调用方值，`null/undefined` 变为 `undefined`；后台重投探测分支不传。代码用 `??`，不是把所有 falsy 值都清空。 |
| `model` | 原模型为非空字符串则设置；`modelOverride` 为真值再覆盖。卡片没有统一默认的模型 ID。 |
| `effort` | 取会话 `effort_level`、本次 `effortOverride`、Chat 模型配置中首个非 nullish 值；有待生效 patch 时先读 patch。目标模型的 `effort_options` 非空且不包含该值则省略；最终仅写入真值。**线上的字段名是 `effort`，不是设置名 `effort_level`。** |
| `thinking_mode` | 同样区分会话、本次和配置；`off` 可保留，不支持的其他值会尝试推荐项、再尝试首个非 `off` 项。普通追加时不传 `paprika_mode` 给构造器；其他路径若传它，则它也作为 `thinking_mode`。 |
| 首条消息 | 候选有 prompt、附件、文件或同步来源，且不是 `prefillOnly` 才准备内联创建。`inlineCreateConversationParams` 在派发时变成 `createConversationParams`。设 `n=modelOverride || model`：有创建参数时力度和思考解析器收到 `(undefined,n,override)`，普通追加则是 `(n,n,override)`。不是给整个版本写死一个力度。 |
| 按需字段 | `onboarding_chat_variant`、`input_mode`（未经用户审阅的路径可为 `unreviewed`）、非空 `tools/tool_states/quotes/hidden_context`、接受研究建议时的 `compass_suggestion_accept:true`、文件发布时的 `publish_file.sandbox_path`、`turn_message_uuids`（按有值加入 `human_message_uuid/assistant_message_uuid`）。可选上下文不等于卡片自身另有一段固定提示。 |
| 最终序列化 | 发送层合入 `attachments/files/sync_sources`；`rendering_mode='messages'`；可选 `completion_request_id`、`create_conversation_params`。`Mn` 在该对象中显式将 `text`、`organization_uuid`、`conversation_uuid` 置 `undefined`，因此普通 JSON 序列化不会写出这些键。对象里临时出现字段，不代表线上必有该字段。 |

可复核调用点：`shared-33-BnmCH4hK.js` @325782（Chat 草稿覆盖值）；`shared-26-HtKWSjuR.js` @14617、15433（力度和模式解析）、@205484（内联创建）；`shared-174-Uzjlgfhw.js` @38752（patch）；`c04a1223c-DVf1fCeh.js` @539651（首条派发）；`cc044636c-BFohhX7U.js` @47507、51547、66098（`Nm`、`Ym`、普通追加）；`c81b22736-BPj4-Hdj.js` @6290、29535、30748（最终组装和序列化）。**未证实**：某次真实发送的具体模型或力度、服务端在字段缺省时使用的值、模型采样温度、最终 token 上限。本次没有采集该类运行时数据。

## 7. 证据、复核方法与未确认项

- **包身份**：Windows 包 `Claude_6.28899.6.0_x64__pzs8sxrjxfjjc`，目标 `app/resources/ion-dist.asar`，大小 `224731610` 字节，SHA-256 `f0a85d25778a59c4ee8018c6c00500ed4a687a85ec5ca61f129b54265afe86d4`。不是同机另一个名为 `claude.exe` 的 CLI 进程。文中模块名均相对 ASAR 内的 `assets/v1/`；`@` 是模块按 UTF-8 解码后的零起始字符位置，不是 EXE 虚拟地址。
- **REA 主证据**：`analyze_javascript_application` 的 `parent_evidence_id=ev_1f04b901679e363e6299ff4a071c9f82e7756f639a70da6d78add1eda49528ce`，对应 `c6056b962`、`c25f560cb`、`c8abb834a`、`ccc416cfd` 四个目标，解析失败 0。第二组 `ev_68cc489d6fcd86b0ea42ec398bf32c9dd8aa4ca30097fb5cf2070f8819deae5c`，对应 `cda49a95b`、`c06cf64bb`、`c5259f582`、`c04a1223c`，解析失败 0。两组都是定向分析，不代表全部 6262 个相关文件都做过 AST 分析；语义图有截断。其他精确数值和文案按模块原文补核，而非从图节点数估计。
- **附录怎样复核**：在 `c6056b962-CBXCQHea.js` 搜 `function ra()` 到 `function oa()`：逐项提取 `id,message,requiredIntegrations`（包括科学记数法 `2e3`，即 ID 2000）。416 条记录数与段内 `message:Z(` 数相等，编号无重复。再找 `la=[{id:9101` 及 `Ds={SoftwareEngineer:`：分别有 3 个显式 `expanded` 和 100 个 `prompt:Q.*` 引用；按 key 连到 `i18n/en-US.json`。生成附录前核过该 JS 和该 JSON 的成员 SHA-256 与 ASAR 目录声明一致。这是内容一致性检查，不是发行方签名鉴定。
- **工具异常**：另一个容器 `app.asar` 的解包伴随成员 `node_modules/@ant/claude-native/claude-native-binding.node` 与该包内摘要不符，REA 按默认策略拒绝。没有绕过检查，也没有用该成员作证。上面两个成功的 Evidence 都来自独立的 `ion-dist.asar`。
- **边界**：这是发布版 JavaScript 的逻辑还原，不是恢复原始 TypeScript 工程。没有读取历史对话、登录凭据或账户配置；没有连接后端、执行样本内的指令或进行交易。运行时实验分配、动态语言包、按用户生成的建议、服务端二次组装及最终推理参数均不是本报告的实测事实。本地英语词表与其他语言/在线版本可以不同。
- **怎样解读“全部”**：三个具名引导目录在附录中逐项列全；模型建议和远端模板不可能靠枚举静态文案列全。比如 `c62608e08-DFTnpArA.js` 的邮件入口只把 `organizationUuid,promptId` 交给 `getEmailSuggestedPrompt`，从响应取 `promptText`；通知的 `suggestedReply` 在特定新建会话路径被存作 `prefillOnly:true`（`c6d7b6a07-DZ7dKk1A.js` @5329）。这两者都不能冒充附录里的静态首条消息。

## 附录 A：分类文案库（416 条）

以下是 `ra()`、`aa()` 两个目录的全部编号记录，不是某次登录时屏幕上的选项。取 `en-US` 的本地化值；若无该 key，取随包 `defaultMessage`。按第 2 节的类别模板代入完整标题即可还原正文。末列是条目声明的依赖，不表示实际调用过连接器。

| ID | 类别 | 英文标题 / 模板输入 | 文案 key | requiredIntegrations |
|---|---|---|---|---|
| 2339 | drive | Summarize my top projects this quarter | BAiMB4kbFU | drive |
| 2340 | drive | Analyze my writing style based on my docs | BHMquAUiGk | drive |
| 2342 | drive | Give me a TLDR on the new docs I’ve been given access to | b2db5QKACQ | drive |
| 2344 | drive | Identify what my top 3 priorities should be today | n1tUYtmIxq | drive |
| 2346 | drive | Find which of my ideas have gained the most traction at work | wRIe18zwTV | drive |
| 2347 | drive | Tell me how my project focus has evolved over time | FgBnyxzeMH | drive |
| 2349 | drive | Locate documents that represent pivotal moments in my thinking | WIMwEPeCMH | drive |
| 2350 | drive | Surface unexpected connections across my different documents | NKvK9QsK5j | drive |
| 2390 | drive | Identify and visualize my most brilliant moments from my documents | mKtXUiA1KV | drive |
| 2391 | drive | Look at my docs and tell me what kind of genre writer I could be | m0v6RJWzYT | drive |
| 2394 | drive | Reveal blind spots in my knowledge base | imeEPA0DvL | drive |
| 2395 | drive | What idea themes consistently appear across all my documents? | NLReSRb8fC | drive |
| 2354 | calendar | Look at how my calendar has shifted this month compared to last | shyMrX4dFu | calendar |
| 2359 | calendar | Show me insights about my meeting attendance patterns | TBwDvZoAhF | calendar |
| 2360 | calendar | Tell me which recurring meetings take up most of my time | vO7dtqpbwv | calendar |
| 2361 | calendar | Analyze if my actual meetings align with my stated priorities | 6mSMhZwJ0n | calendar |
| 2362 | calendar | Analyze my calendar for meeting optimization | mvd/tJwcAr | calendar |
| 2363 | calendar | Tell me what my calendar reveals about my work-life balance | /8Vwh//99Y | calendar |
| 2364 | calendar | Identify how my calendar habits reflect my personal priorities | W+Fc40havy | calendar |
| 2365 | calendar | Show me how my seasonal patterns affect my scheduling and energy | cZKRCX/m7i | calendar |
| 2366 | calendar | Reflect on my calendar as if I was 100 years old looking back at this time | /CfwhuIpUP | calendar |
| 2367 | calendar | Give me tips on how to organize my calendar | HTqvt7OTAX | calendar |
| 2381 | calendar | Transform my calendar into a fantasy quest journal | NppJlnOBlI | calendar |
| 2382 | calendar | Turn my calendar events into a poetic ‘day in the life’ narrative | HN5rBNAiB3 | calendar |
| 2388 | calendar | Predict my next stress point by analyzing my calendar density patterns | O3O40hWQWC | calendar |
| 2389 | calendar | Create a visual guide for calendar management based on my ennegram | rbNsWEFtov | calendar |
| 2393 | calendar | Visualize where my time truly goes each week | yO0Q2FnEba | calendar |
| 2368 | gmail | Analyze my email communication style | 7vA7eH7ziY | gmail |
| 2372 | gmail | Tell me how I can optimize my inbox | opHLS0Gtwb | gmail |
| 2373 | gmail | Pull out important points from my latest work emails | S7uZ3+xl+E | gmail |
| 2375 | gmail | Tell me which emails I subscribe to usually go unread | yrdM22UBwm | gmail |
| 2376 | gmail | Tell me about my email organization habits | Go3w1FnNwd | gmail |
| 2377 | gmail | See what emotional themes emerge from my email conversations | ej+OgiDjKA | gmail |
| 2378 | gmail | Let me know how I can be more persuasive in my emails | 8fvWcGtKv6 | gmail |
| 2379 | gmail | Show me any tricks that can help me manage email | LVXv9t69ey | gmail |
| 2383 | gmail | Write a pretend 1-page newspaper based on my integrations? | IU867V55qz | gmail,calendar,drive |
| 2384 | gmail | If my email inbox was a reality TV show, who would be voted off the island first? | z0lmb22Xrl | gmail |
| 2385 | gmail | Create a diplomatic response to my most challenging recent email thread | Reuevm3yyI | gmail |
| 2386 | gmail | Generate a ‘personal brand statement’ based on how I communicate in email | 7jWv891ArH | gmail |
| 2387 | gmail | Casually look through my work integrations to find people who seem to support my career growth | 3XiyrXrFdP | gmail,drive,calendar |
| 2392 | gmail | Look through my emails and tell me where I’m avoiding something important | c9XxyGP4pu | gmail |
| 2396 | gmail | Create ‘missed connections’ personal ads based on my most interesting email exchanges | +Zrv75jPQ8 | gmail |
| 2520 | research_analysis | Research how to write documentation that people will actually want to read | OC2638oeaU | compass |
| 2521 | research_analysis | Find the best way to explain our product to new users, use my docs as needed | F7EDf8t8Bo | compass |
| 2522 | research_analysis | Navigate the maze of healthcare compliance requirements | 5q8WUtVePQ | compass |
| 2523 | research_analysis | Find the best tools for managing remote team communication | dm9Yw2VvWj | compass |
| 2524 | research_analysis | Go deep on the secret behind companies with amazing customer service | ZvaAUTg4NJ | compass |
| 2525 | research_analysis | Discover fresh angles on my writing based on my docs | uwBO9AZ2Hm | compass |
| 2526 | research_analysis | Dive deep on what travel trends will be for the next five years | mbQ/lqLcNs | compass |
| 2527 | research_analysis | Understand what’s happening with tariffs right now | eRhfriCbst | compass |
| 2528 | research_analysis | Find the weird science behind everyday products people love | zg9HRwVQXY | compass |
| 2529 | research_analysis | Research and deliver findings relevant to me as a time-traveler from 2050 | 6anL43QNOG | compass |
| 2530 | research_analysis | Find the most compelling stories about an important topic from my docs | c6E7Ns074y | compass |
| 2531 | research_analysis | Determine my main competitors based on my docs and show me what my competitors are doing differently this year | fGotzCjtN8 | compass |
| 2532 | research_analysis | Identify the most important performance differences between the latest accelerators from nvidia, google, and amazon? | Qv+TmDOB+G | compass |
| 2533 | research_analysis | Extract the most actionable insights from my meeting notes that I’m not acting on | MbOsM24VjX | compass |
| 2534 | research_analysis | Come up with novel ideas for projects based on my docs | XMCRXRR86O | compass |
| 2535 | research_analysis | Map the evolution of sleep research in the past decade | gy3b4CEGLa | compass |
| 2536 | research_analysis | Identify emerging patterns in human and machine relationships | YwCdDoWQAn | compass |
| 2537 | research_analysis | Compare researchers’ disagreements about climate solutions | 7cQcGbmOxx | compass |
| 2538 | research_analysis | Examine how fermentation discoveries changed ancient diets | HpMrOkiJqY | compass |
| 2539 | research_analysis | Find how humans realized teeth need cleaning | 7NSNQf+5Op | compass |
| 2540 | research_analysis | Explore why we even developed singing (is it just happy noises?) | xFqIyfOj5q | compass |
| 2541 | research_analysis | Track invention of the idea of “free time” - when did that start? | 41tDkZbmHx | compass |
| 2542 | research_analysis | Research how money became a thing | A/qDo0Z4Nh | compass |
| 2543 | research_analysis | Discover how humans figured out “those mushrooms = bad idea” | YoDuuGR1CH | compass |
| 2544 | research_analysis | Investigate when we realized trees could talk (chemically) | T5axdlsZV+ | compass |
| 1989 | coding_development | Look over my code and give me tips | sFh7WnEtyI | — |
| 1990 | coding_development | Vibe code with me | R65N0UmwjS | — |
| 1991 | coding_development | Quiz me on python code | Ds+14kWKcO | — |
| 1992 | coding_development | Evaluate my coding style based on a snippet | D4odiUdkdz | — |
| 1993 | coding_development | Tell me what programming paradigm suits my thinking style | NFRDlqGMBP | — |
| 1994 | coding_development | Assess my approach to debugging problems | TBoReog6KM | — |
| 1995 | coding_development | Challenge me with increasingly difficult coding puzzles | xE158KfumR | — |
| 1996 | coding_development | Help me develop a personal learning roadmap for coding | 6jSHuQuOml | — |
| 1997 | coding_development | Help me turn a screenshot into working code | W1p5P1lW4C | — |
| 1998 | coding_development | Design a game that teaches coding concepts through storytelling | OnhD8kTaOY | — |
| 1999 | coding_development | Invent a coding language based on my favorite hobby | eokTKz9/1x | — |
| 2000 | coding_development | Design a digital pet that grows based on my coding habits | 4qIUejH8/a | — |
| 2001 | coding_development | Create a coding Easter egg that would make my team smile | 9Bf7LjRllF | — |
| 2002 | coding_development | Build an app based on my idea | M25lH6y0cS | — |
| 2003 | coding_development | Debug my code and give me tips | FBttfgvRSO | — |
| 2004 | coding_development | Design a software architecture | h+6fAU9cuG | — |
| 2005 | coding_development | Explain a programming concept | DcD966yJAY | — |
| 2006 | coding_development | Plan a development roadmap | K0ZMFnTFTh | — |
| 2007 | coding_development | Write unit test cases | ySeDgsnF6S | — |
| 2008 | coding_development | Create API documentation | ypt6LvOYQX | — |
| 2009 | coding_development | Design database schemas | 4oY3gtp9NE | — |
| 2010 | coding_development | Develop coding standards | cywOxhro3/ | — |
| 2011 | coding_development | Develop code reviews to speed me up | hbTL7BHqfK | — |
| 2012 | coding_development | Create technical specifications | /SCaxB45dl | — |
| 2013 | coding_development | Design UI/UX wireframes | W/a420G5L4 | — |
| 2014 | coding_development | Develop deployment strategies | ooCZAQkrnU | — |
| 2015 | coding_development | Create refactoring plans | IFLDB/e2/W | — |
| 2016 | coding_development | Design microservices | 1EHx8IcM+1 | — |
| 2017 | coding_development | Develop algorithm solutions | w2gqsKIDCb | — |
| 2018 | coding_development | Create security protocols | ZaSODu2KvN | — |
| 2019 | coding_development | Design feature flags | pqBRTUkZU6 | — |
| 2020 | coding_development | Develop performance benchmarks | CuOq32oaUc | — |
| 2021 | coding_development | Create debugging workflows | R4gYUx6uo6 | — |
| 2022 | coding_development | Design data structures | vI6Ezw2z9R | — |
| 2023 | coding_development | Develop integration strategies | rLbkjWAPUf | — |
| 2024 | coding_development | Create dependency maps | ECkQRhGtsY | — |
| 2025 | coding_development | Design error handling | 3kf5pjbgvn | — |
| 2026 | coding_development | Develop CI/CD pipelines | 6pcmRPP4Qe | — |
| 2027 | coding_development | Create technical diagrams | xpSoNjOIGX | — |
| 2028 | coding_development | Design scalability plans | upGTebaT2V | — |
| 2029 | coding_development | Develop project estimates | 24W3Z/vgqo | — |
| 2030 | coding_development | Create code snippets | xpa26zBvax | — |
| 2031 | coding_development | Design logging systems | MQxMV15Vuy | — |
| 2032 | coding_development | Develop technical debt analysis | Frq1+sK22T | — |
| 2033 | coding_development | Create monitoring solutions | kquMdbVTtp | — |
| 2077 | learning_studying | Design a learning challenge that pushes my creative boundaries | MjKVk9pYDX | — |
| 2078 | learning_studying | Explain a concept in simple terms | LW4P63qBFS | — |
| 2079 | learning_studying | Help me understand a complex topic from scratch | JEVhJOvLsU | — |
| 2080 | learning_studying | Create a curriculum inspired by my favorite cultural movement | 4kzBd4LK9U | — |
| 2081 | learning_studying | Develop a learning approach that embraces beautiful contradictions | MQeX/2shE1 | — |
| 2082 | learning_studying | Transform a dry subject into something fascinating | MYeFELytt1 | — |
| 2083 | learning_studying | Develop a learning framework based on my personal heroes | g8BUI9KUfG | — |
| 2084 | learning_studying | Create a knowledge map that reveals surprising patterns in what I know | K1r9tGbIgl | — |
| 2085 | learning_studying | Transform these notes into a structured summary | 4VW9V8nJcq | — |
| 2086 | learning_studying | Help me make sense of these ideas | QUSxHPHFEe | — |
| 2087 | learning_studying | Find patterns in my research | ywvVnimN8M | — |
| 2088 | learning_studying | Explain a complex topic simply | DD7vnjM3m/ | — |
| 2089 | learning_studying | Create a study plan | K1Wim6s1df | — |
| 2090 | learning_studying | Design a lesson or curriculum | MvKwBovt6M | — |
| 2091 | learning_studying | Compare learning resources | anpfzpx/GQ | — |
| 2092 | learning_studying | Find the best books on a subject | mWpDUMson5 | — |
| 2093 | learning_studying | Prepare for an exam or interview | fIYLke2heI | — |
| 2094 | learning_studying | Create effective flashcards | KQi4oS+dSJ | — |
| 2095 | learning_studying | Develop learning objectives | DaqiSFmaTH | — |
| 2096 | learning_studying | Summarize my academic papers | WLeFW5ZvaJ | — |
| 2097 | learning_studying | Create assessment questions | eGSwj20PZ5 | — |
| 2098 | learning_studying | Develop research methodologies | nWHrUH64I6 | — |
| 2099 | learning_studying | Create learning timelines | PSoi9GevSS | — |
| 2100 | learning_studying | Design educational activities | 1ZIjSa8+LQ | — |
| 2101 | learning_studying | Develop concept maps | VLViqrrySY | — |
| 2102 | learning_studying | Create good lecture notes | PunAR9NaYF | — |
| 2103 | learning_studying | Design presentation visuals | 6T4u6NjkO4 | — |
| 2104 | learning_studying | Develop learning frameworks | FqQCVivM7p | — |
| 2105 | learning_studying | Create annotated bibliographies | kvz5g990af | — |
| 2106 | learning_studying | Design learning journals | 8lwpelX5d1 | — |
| 2107 | learning_studying | Develop discussion prompts | WICNzS62vA | — |
| 2108 | learning_studying | Create educational games | Ka9OnUXY6j | — |
| 2109 | learning_studying | Develop teaching strategies | 69qa1LgvPx | — |
| 2110 | learning_studying | Create educational rubrics | Kh+PBhuovF | — |
| 2111 | learning_studying | Design learning modules | qq2NarEOef | — |
| 2112 | learning_studying | Develop critical analyses | KvLdmmnxIn | — |
| 2113 | learning_studying | Design research questions | XhVWHG9Sdk | — |
| 2114 | learning_studying | Develop reflection exercises | CXejFSlVy9 | — |
| 2115 | learning_studying | Create study summaries | IMtWPkCWsn | — |
| 2116 | learning_studying | Design learning portfolios | zew3RWdo0O | — |
| 2117 | learning_studying | Create feedback for student work | yr9oDimBZn | — |
| 2118 | learning_studying | Design learning challenges | 7IWwSWjeJ2 | — |
| 2119 | learning_studying | Find credible sources for my research | Xjd3yRvEax | compass |
| 2120 | learning_studying | Provide evidence-based insights for my topic | ikHJ281kAo | compass |
| 2034 | writing_content_creation | Craft a manifesto that captures the essence of my boldest ideas | B6d6kkXGBJ | drive |
| 2035 | writing_content_creation | Help me develop my unique voice as a writer | gyv4YFl23f | — |
| 2036 | writing_content_creation | Help me identify my writing weaknesses | 1s7oVAi0Pd | — |
| 2037 | writing_content_creation | Create a piece that blends two completely different writing styles | nb4kh9OP1j | — |
| 2038 | writing_content_creation | Reimagine a piece of my writing as an edge-of-your-seat thriller | 8NLHBTPbYG | drive |
| 2039 | writing_content_creation | Compare my writing style to famous authors | K0f9rGv0rF | — |
| 2040 | writing_content_creation | Craft something that reads differently depending on the reader’s mood | DI9vTZal0r | — |
| 2041 | writing_content_creation | Write something in the voice of my favorite historical figure | 0qIu5n2O0T | — |
| 2042 | writing_content_creation | Help me develop a unique voice for an audience | 6POC1rfq2m | — |
| 2043 | writing_content_creation | Edit my content | mb9uhDVJvz | — |
| 2044 | writing_content_creation | Create a content strategy | h6NFwZ/ZfT | — |
| 2045 | writing_content_creation | Brainstorm creative ideas | Jt83/JbsM9 | — |
| 2046 | writing_content_creation | Research topics for my writing | FDvFbZAnkI | — |
| 2047 | writing_content_creation | Improve my writing style | zU/XTFnUcv | — |
| 2048 | writing_content_creation | Draft an outline for my project | m2h0HzFxJe | — |
| 2049 | writing_content_creation | Develop character profiles | dQMhHY8Y8F | — |
| 2050 | writing_content_creation | Create engaging headlines | uwmx8aAqhK | — |
| 2051 | writing_content_creation | Draft email newsletters | oOqRRJkjP4 | — |
| 2052 | writing_content_creation | Develop content calendars | LRp9H50HvB | — |
| 2053 | writing_content_creation | Create social media posts | wW46ph9C8F | — |
| 2054 | writing_content_creation | Write compelling CTAs | pPDiLJ7Tqn | — |
| 2055 | writing_content_creation | Develop brand voice guides | jcgJlYmihS | — |
| 2056 | writing_content_creation | Create blog article series | zgePq4YWja | — |
| 2057 | writing_content_creation | Write product descriptions | 6DvwCDYOOq | — |
| 2058 | writing_content_creation | Develop podcast scripts | OywQHgrPsb | — |
| 2059 | writing_content_creation | Create interview questions | zDzRyPEZp4 | — |
| 2060 | writing_content_creation | Write video scripts | mcZekvOn+b | — |
| 2061 | writing_content_creation | Develop storytelling frameworks | FtF4XJBOnM | — |
| 2062 | writing_content_creation | Create persuasive arguments | Sx557ZzqU7 | — |
| 2063 | writing_content_creation | Write executive summaries | 9sQjL5+ERx | — |
| 2064 | writing_content_creation | Develop content templates | KODWgKvjNm | — |
| 2065 | writing_content_creation | Create user documentation | idyrQqR3Op | — |
| 2066 | writing_content_creation | Write case studies | mL4lFjUWH5 | — |
| 2067 | writing_content_creation | Develop content briefs | N5Kq2Xd38l | — |
| 2068 | writing_content_creation | Create presentation scripts | 99zE2lO2CZ | — |
| 2069 | writing_content_creation | Write speech drafts | Ht+93KSR1n | — |
| 2070 | writing_content_creation | Develop instructional content | 8sVyx8jP2l | — |
| 2071 | writing_content_creation | Create FAQ resources | 90CPqQ4+hb | — |
| 2072 | writing_content_creation | Write marketing copy | VV52V32lyU | — |
| 2073 | writing_content_creation | Write grant proposals | 1l3TsNOpQv | — |
| 2074 | writing_content_creation | Develop editorial guidelines | aKQLCVno9a | — |
| 2075 | writing_content_creation | Create technical explanations | xmefZ+Uw9Y | — |
| 2076 | writing_content_creation | Write event descriptions | skCx6nY/tQ | — |
| 2121 | business_strategy | Test my negotiation tactics with scenarios | tX7OhpahBs | — |
| 2122 | business_strategy | Quiz me on my business skills | wb5rCkcE/G | — |
| 2123 | business_strategy | Help me develop and hone a strategy | giXG/GpDn5 | — |
| 2124 | business_strategy | Map the unexpected connections between unrelated market trends | J4VKxFx4zj | — |
| 2125 | business_strategy | Reimagine my business as if it were founded 100 years in the future | aC9ShPqiab | — |
| 2126 | business_strategy | Design a strategy game based on my business challenges | UYECQdYEFG | — |
| 2127 | business_strategy | Develop a business ecosystem inspired by my personal passions | 3pUyqycRDL | — |
| 2128 | business_strategy | Create a business model canvas that breaks every conventional rule | J+tFYxRhf+ | — |
| 2129 | business_strategy | Design a strategy inspired by patterns found in nature | gHQ4npSc7U | — |
| 2130 | business_strategy | Develop a business plan | meb6sWxoUF | — |
| 2131 | business_strategy | Analyze market opportunities | /BiZHS29Z7 | — |
| 2132 | business_strategy | Create a marketing strategy | RuSvFFJE4T | — |
| 2133 | business_strategy | Improve operational efficiency | a/C7Yg2mcE | — |
| 2134 | business_strategy | Draft a pitch or proposal | ci4D5uzZJY | — |
| 2135 | business_strategy | Build financial projections | JN0cYGzK/+ | — |
| 2136 | business_strategy | Conduct competitor analysis | EGsWIKN81T | — |
| 2137 | business_strategy | Create customer personas | 2b0ecdVBZJ | — |
| 2138 | business_strategy | Develop pricing strategies | 3R0N838Y/F | — |
| 2139 | business_strategy | Plan product launches | 5fHoQfVI8V | — |
| 2140 | business_strategy | Create sales presentations | nngfvXXvp2 | — |
| 2141 | business_strategy | Design growth frameworks | up8uZVdSe9 | — |
| 2142 | business_strategy | Develop KPI dashboards | l4GydLVH9R | — |
| 2143 | business_strategy | Create business processes | Wr/ipq2hYs | — |
| 2144 | business_strategy | Analyze business metrics | NoYszDBZks | — |
| 2145 | business_strategy | Develop stakeholder communications | dSnDllCwXQ | — |
| 2146 | business_strategy | Plan market research | 604ZbY50uJ | — |
| 2147 | business_strategy | Create strategic partnerships | 8tW3zd9e6X | — |
| 2148 | business_strategy | Develop risk assessments | GeKY1UT4ea | — |
| 2149 | business_strategy | Plan organizational structure | 2sy2QUzqHO | — |
| 2150 | business_strategy | Create recruiting strategies | 4aMNtgygYT | — |
| 2151 | business_strategy | Analyze great investment pitches | hebeMEkUIN | compass |
| 2152 | business_strategy | Plan budget allocations | mjq3MAiNNI | — |
| 2153 | business_strategy | Create vendor evaluations | 5t4F/crY9k | — |
| 2154 | business_strategy | Develop client proposals | D42dV+usdc | — |
| 2155 | business_strategy | Plan business scaling strategies | zBpo2c5nVc | — |
| 2156 | business_strategy | Create business pivots | 4VTx8Y4oCJ | — |
| 2157 | business_strategy | Develop brand positioning | z6mgUZvDTf | — |
| 2158 | business_strategy | Plan expansion opportunities | /itkOULoWx | — |
| 2159 | business_strategy | Create revenue forecasts | zj12Dd5pec | — |
| 2160 | business_strategy | Develop sustainability initiatives | CaeaP9fJWo | — |
| 2161 | business_strategy | Plan business acquisitions | bzY1U8fiZs | — |
| 2163 | business_strategy | Develop distribution strategies | l01Kti4ItN | — |
| 2164 | business_strategy | Research top go-to-market strategies | 9VwdMjJszo | compass |
| 2165 | business_strategy | Create customer journeys | NP6oKcbfQZ | — |
| 2166 | design_creativity | Help me identify my creative style | NqGw76gHJP | — |
| 2167 | design_creativity | Quiz me on how to give good design feedback in a crit | Qr1Q5eAG7t | — |
| 2168 | design_creativity | Design a chracter profile based on my creative super power | 9U/SX5lot9 | — |
| 2169 | design_creativity | Generate a list of powerful words to use in a client presentation | J9R3MDB3ob | — |
| 2170 | design_creativity | Reimagine this everyday object for a radically different culture | o1hTN6xWi3 | — |
| 2171 | design_creativity | Design an experience that changes how people perceive time | KVuLjGjnmW | — |
| 2172 | design_creativity | Create something inspired by the most beautiful mistake | 9dCQ8j6CAs | — |
| 2173 | design_creativity | Design an interactive installation based on my personal values | PbpYC5WqsO | — |
| 2174 | design_creativity | Create a visual language for emotions that have no names | pzH4wke5jY | — |
| 2175 | design_creativity | Design something that bridges ancient techniques and futuristic concepts | TpbaAP3qZ9 | — |
| 2176 | design_creativity | Design an experience that transforms digital connections into physical ones | ReWRHtmyJe | — |
| 2177 | design_creativity | Outline an ideation workshop that will blow away my creative team | BDkNPgbIh6 | — |
| 2178 | design_creativity | Help me design a creative offsite that will be legendary | 6jbjXU4Hlg | — |
| 2179 | design_creativity | Analyze my design aesthetic from examples | T2ALJ8VaJI | — |
| 2180 | design_creativity | Test my eye for detail with examples | l8fhXVFKUs | — |
| 2181 | design_creativity | Quiz me on design principles and theory | wDB2DbDcqL | — |
| 2182 | design_creativity | Transform my concept into a detailed design specification | cDcH0tvOZw | — |
| 2183 | design_creativity | Help me make something more user-friendly | uJy3CcS49i | — |
| 2184 | design_creativity | Brainstorm creative concepts | UwunJdOlJA | — |
| 2185 | design_creativity | Plan milestones for a creative project | 67yjnvLmzu | — |
| 2186 | design_creativity | Write a solid creative brief | LvJXl1AyH1 | — |
| 2187 | design_creativity | Generate design inspiration from history | L/fjg7ajJn | compass |
| 2188 | design_creativity | Create a style guide | DlJOb9BrmQ | — |
| 2189 | design_creativity | Translate a brief into design items | LXYYHhSmej | — |
| 2190 | design_creativity | Create on-trend color palettes | f6p42GDky3 | compass |
| 2191 | design_creativity | Develop brand personas | NxRJLSINR/ | — |
| 2192 | design_creativity | Write compelling copy | a2J/UU9MRp | — |
| 2193 | design_creativity | Plan friction-free user experience flows | ramkRdjYR2 | — |
| 2194 | design_creativity | Generate character concepts for fiction | RSmtCyBgZ7 | — |
| 2195 | design_creativity | Develop storytelling frameworks | FtF4XJBOnM | — |
| 2196 | design_creativity | Create mood boards | pZnaKfw4vK | — |
| 2197 | design_creativity | Design a presentation layout | bXSQXHTTLY | — |
| 2198 | design_creativity | Plan content calendars | +V/48rBEwQ | — |
| 2199 | design_creativity | Develop naming conventions | Xc4dmCfJ1N | — |
| 2200 | design_creativity | Research good typography systems | kQeiUjaveG | compass |
| 2201 | design_creativity | Generate illustration ideas | 62gOmANBJ8 | — |
| 2202 | design_creativity | Plan a creative brainstorm with clients | 4swRc8wnCX | — |
| 2203 | design_creativity | Create logo variations | 2crLKNG8YF | — |
| 2204 | design_creativity | Develop marketing campaigns | IRi0ZHvltT | — |
| 2205 | design_creativity | Write creative prompts for LLMs | HXH48rAKcA | — |
| 2206 | design_creativity | Plan videogame storyboards | fDsVZzkaX5 | — |
| 2207 | design_creativity | Generate packaging concepts | g/gfZWF2eT | — |
| 2208 | design_creativity | Create social media templates | DnmDVStIMp | — |
| 2209 | design_creativity | Develop product narratives | AhJKjp+S+I | — |
| 2210 | design_creativity | Design email newsletters | vYpC3fDa2x | — |
| 2211 | design_creativity | Create website structures | l0KdwEPjjF | — |
| 2212 | design_creativity | Plan photography shoots | 1zeMLU3XGz | — |
| 2213 | design_creativity | Generate animation concepts | DA2GRc5Ejh | — |
| 2214 | design_creativity | Create portfolio presentations | Fz46j6PVXH | — |
| 2215 | design_creativity | Develop editorial calendars | fkTdKUg/tY | — |
| 2216 | design_creativity | Design event materials | YgzwBO/yTq | — |
| 2217 | design_creativity | Create content strategies | i2+Dyh5tAM | — |
| 2218 | life_stuff | Help me reflect on an experience | F0mgakuoKr | — |
| 2219 | life_stuff | Help me work through a decision | MAaWoRhnhI | — |
| 2220 | life_stuff | Transform my personal goals into an actionable plan | LZmVKNJWMV | — |
| 2221 | life_stuff | Roleplay difficult conversations I need to prepare for | hzPj+FU/1R | — |
| 2222 | life_stuff | Guide me through a decision-making framework for a life choice | rCjtxDkG3S | — |
| 2223 | life_stuff | Create a routine for a goal | ecA2Ec1wCt | — |
| 2224 | life_stuff | Plan my day or week | v2jfsVcSj7 | — |
| 2225 | life_stuff | Help with decision making | aM7La1VyKp | — |
| 2226 | life_stuff | Create a personal development plan | pQvCOQPe7L | — |
| 2227 | life_stuff | Generate gift or travel ideas | rSmKjXFhg5 | — |
| 2228 | life_stuff | Improve my habits | rCS/p9QoRY | — |
| 2229 | life_stuff | Manage my time better | oSygLMstQa | — |
| 2230 | life_stuff | Organize my living space | Jl48WRAZy4 | — |
| 2231 | life_stuff | Create a personal budget | HIRteEbt7/ | — |
| 2232 | life_stuff | Plan healthy meals | egk6MV15Dy | — |
| 2233 | life_stuff | Develop exercise routines | MRPsKOKvjK | — |
| 2234 | life_stuff | Improve sleep habits | VtLkxLpuc4 | — |
| 2235 | life_stuff | Build better relationships | 9p2L9OsKVL | — |
| 2236 | life_stuff | Manage personal stress | 3xTzKjImkn | — |
| 2237 | life_stuff | Create family activities | uBDooJG6k6 | — |
| 2238 | life_stuff | Plan special celebrations | FV9l1oQHYk | — |
| 2239 | life_stuff | Explore productivity systems | IrWHAkEdQH | — |
| 2240 | life_stuff | Develop mindfulness practices | deJehxP0tx | — |
| 2241 | life_stuff | Create reading lists | oj1mBAO9X7 | — |
| 2242 | life_stuff | Improve communication skills | wP6nVZJ/Id | — |
| 2243 | life_stuff | Handle difficult conversations | dKEerER+k9 | — |
| 2244 | life_stuff | Organize digital files | DPqusTsRcF | — |
| 2245 | life_stuff | Plan home improvements | C2GAF1NJTv | — |
| 2246 | life_stuff | Create cleaning routines | tEN5Zgar6L | — |
| 2247 | life_stuff | Develop personal hobbies | O0plScRH37 | — |
| 2248 | life_stuff | Balance social commitments | mmcoBa6xgp | — |
| 2249 | life_stuff | Track personal goals | 4yEz6TKT21 | — |
| 2250 | life_stuff | Plan educational pursuits | YVHMlpMy6X | — |
| 2251 | life_stuff | Improve financial literacy | oLFUZbAjtt | — |
| 2252 | life_stuff | Develop self-care practices | wm5alracwW | — |
| 2253 | life_stuff | Create morning routines | tDaNmqSzY3 | — |
| 2254 | life_stuff | Manage household tasks | 85bpKRUeGD | — |
| 2255 | life_stuff | Plan retirement activities | WiJSBTogOI | — |
| 2256 | life_stuff | Create family traditions | SUz3dSYNtS | — |
| 2257 | life_stuff | Develop parenting strategies | M48af5JlCN | — |
| 2258 | life_stuff | Improve time management | yXh56szXUy | — |
| 2259 | life_stuff | Create personal boundaries | 0ZY53IFMkW | — |
| 2260 | career_chat | Help me pick the right career for me | geaVOBvHnf | — |
| 2261 | career_chat | Choose a career path based on my astrology | PlTD5LPZ0j | — |
| 2262 | career_chat | Give me a work persona based on my favorite books | M9eEg+x84x | — |
| 2263 | career_chat | Help me role play a talk with my boss | 1rgRd+nECk | — |
| 2264 | career_chat | Give me pointers on being a better manager | N1Ai2w8Rzr | — |
| 2265 | career_chat | Write a job description for my dream life | hfsU8KNIgN | — |
| 2266 | career_chat | Update my resume or LinkedIn | vxX+U7BY/m | — |
| 2267 | career_chat | Prepare for a job interview | ZZs+9RvBit | — |
| 2268 | career_chat | Develop my professional skills | DzwBhwQmwn | — |
| 2269 | career_chat | Navigate workplace challenges | VBcDSYkyPM | — |
| 2270 | career_chat | Plan my career growth | ic094TAU53 | — |
| 2271 | career_chat | Improve my work-life balance | TKTnpNHvHo | — |
| 2272 | career_chat | Network more effectively | w8YaYlajH5 | — |
| 2273 | career_chat | Request a raise or promotion | DRHqynGK8L | — |
| 2274 | career_chat | Create effective cover letters | 5EGDYrQLfB | — |
| 2275 | career_chat | Identify transferable skills | YPAsLHh1lZ | — |
| 2276 | career_chat | Analyze industry trends | vbeZYpbZRy | — |
| 2277 | career_chat | Practice salary negotiations | c7bqWsRlDO | — |
| 2278 | career_chat | Build my personal brand | MyePx0R197 | — |
| 2279 | career_chat | Handle difficult colleagues | gPN9Bjnbv3 | — |
| 2280 | career_chat | Develop leadership abilities | hKc2jvJX9m | — |
| 2281 | career_chat | Manage workplace stress | UmFi1cxWyQ | — |
| 2282 | career_chat | Explore career transitions | cRYcNFHk6g | — |
| 2283 | career_chat | Draft professional emails | b4TryZ9Qnk | — |
| 2284 | career_chat | Prepare presentations | BfCHsqI2QY | — |
| 2285 | career_chat | Build team communication | 2O4rj03SC4 | — |
| 2286 | career_chat | Improve public speaking | Yk9U+tDBlw | — |
| 2287 | career_chat | Track professional accomplishments | rW3hEl/AXP | — |
| 2288 | career_chat | Handle performance reviews | x2hQalyHfL | — |
| 2289 | career_chat | Understand workplace politics | MHGeEOEwAp | — |
| 2290 | career_chat | Create workplace boundaries | EjhPHLcrhE | — |
| 2291 | career_chat | Find mentorship opportunities | DRRgMtELec | — |
| 2292 | career_chat | Manage remote work | /Isfc2xCo2 | — |
| 2293 | career_chat | Develop executive presence | 7bG3XZnOc8 | — |
| 2294 | career_chat | Handle workplace feedback | d1d+XCOm7o | — |
| 2295 | career_chat | Analyze job descriptions | 5MqrMLTlb6 | — |
| 2296 | career_chat | Create professional goals | jDoIMYr5Wq | — |
| 2297 | career_chat | Plan continuing education | rd0MmWcmMT | — |
| 2298 | career_chat | Strengthen workplace relationships | +m19gqY6SA | — |
| 2299 | career_chat | Improve technical skills | c2T59IBYsH | — |
| 2300 | career_chat | Manage project timelines | CYN4/rQNLO | — |
| 2301 | career_chat | Handle workplace conflicts | aeMIrE+A4M | — |
| 2302 | career_chat | Prepare for promotions | B24xli2da3 | — |
| 2303 | career_chat | Balance multiple projects | pxRjn+t2XJ | — |
| 2304 | claudes_choice | Have a philosophical discussion | 1eKkKYG88t | — |
| 2305 | claudes_choice | Explore a fascinating concept | H3DUo/xAaT | — |
| 2306 | claudes_choice | Learn something unexpected | MTntgt0uYf | — |
| 2307 | claudes_choice | Solve an interesting problem | kNAUDIc10z | — |
| 2308 | claudes_choice | Discover a new perspective | njX2hVx7Gl | — |
| 2309 | claudes_choice | Play a word game together | Pm37KHdXDe | — |
| 2310 | claudes_choice | Debate an ethical dilemma | sn1plJ3vbM | — |
| 2311 | claudes_choice | Explore thought experiments | X/riIune9V | — |
| 2312 | claudes_choice | Discuss future technologies | Q5BQbcT8u5 | — |
| 2313 | claudes_choice | Analyze historical turning points | Vu8qjnxW6M | — |
| 2314 | claudes_choice | Create a fictional scenario | IjUinNyjQn | — |
| 2315 | claudes_choice | Investigate scientific mysteries | rR3XvA5qdn | — |
| 2316 | claudes_choice | Consider alternate histories | s1GAsPG4jD | — |
| 2317 | claudes_choice | Explore cognitive biases | FevrBDbHsl | — |
| 2318 | claudes_choice | Discuss creative thinking techniques | Fqrl5hEnNE | — |
| 2319 | claudes_choice | Analyze decision-making frameworks | Bdot0Asb6m | — |
| 2320 | claudes_choice | Explore language evolution | WxxO+Geje4 | — |
| 2321 | claudes_choice | Discuss art interpretation | RDikkAd9zu | — |
| 2322 | claudes_choice | Examine nature phenomena | U8EP7a7Vy2 | — |
| 2323 | claudes_choice | Explore mathematical paradoxes | jt5/bht3dt | — |
| 2324 | claudes_choice | Discuss space exploration questions | YZfsdrMUhC | — |
| 2325 | claudes_choice | Consider economic theories | rt6A4qhZr7 | — |
| 2326 | claudes_choice | Explore psychological phenomena | UrnH1t3J0G | — |
| 2327 | claudes_choice | Discuss musical innovations | QXNv29WKZm | — |
| 2328 | claudes_choice | Analyze literary themes | r3xR9e5TXy | — |
| 2329 | claudes_choice | Explore architectural concepts | bkBPnimOL+ | — |
| 2330 | claudes_choice | Discuss food science | mW1ertKICD | — |
| 2331 | claudes_choice | Consider environmental solutions | gOm0rG5AZT | — |
| 2332 | claudes_choice | Explore memory techniques | cPglZdvPR2 | — |
| 2333 | claudes_choice | Discuss symbolic communication | CEf4/moGtU | — |
| 2334 | claudes_choice | Analyze game theory applications | +9OxliPjhC | — |
| 2335 | claudes_choice | Explore logical fallacies | pPA1v8YGI4 | — |
| 2336 | claudes_choice | Discuss social dynamics | ydhjRp4ZQ9 | — |
| 2337 | claudes_choice | Consider innovation patterns | 0DZWC/rT7D | — |
| 2338 | claudes_choice | Explore ancient wisdom | 4rVLB4ZIOK | — |

## 附录 B：桌面开发者专用卡片（3 条）

这三条显式提供 `expanded`，不套用通用问候模板。

| ID | 显示标题 | 实际展开的英文正文 | 标题 key | 正文 key |
|---|---|---|---|---|
| 9101 | Review my codebase for bugs | Review the code in this folder for bugs, missed edge cases, and anything risky. In a large project, start with the most important code paths. List what you find, most serious first, with file and line, and don’t change any files. If there’s no project here, tell me how to open one. | fU8xYXYzoz | 6owZbCneqy |
| 9102 | Speed up CI | Read this project’s CI configuration and work out what runs on each push, and in what order. Find steps that are repeated, or that could be cached or run in parallel. List the changes likely to save the most time, biggest first, with file and line, and don’t change any files. If there’s no CI configuration here, say so. If there’s no project here, tell me how to open one. | hGX1RERxei | Yv/7lWnrvO |
| 9103 | Get oriented in my codebase | Walk me through the project in this folder as if I’d just joined the team that owns it: what it does, how it’s organized, and how to build, run, and test it. Then pick a main flow and trace it from its entry point through the code, with file references. If there’s no project here, tell me how to open one. | 1FGxT4qGEF | Vnk1Tx9HEB |

## 附录 C：职业角色卡片（100 条）

`Ds` 表的所有 `title:Q.* / prompt:Q.*` 引用均已解析；标题和正文分别本地化。运行时按角色选取最多三项，不会把本表拼成一条消息。

| 角色 | 卡片 ID | 图标 | 显示标题 | 发送正文 | 标题 / 正文 key |
|---|---|---|---|---|---|
| SoftwareEngineer | swe_review_pr | code | Review my PR diff | Review the following PR diff for bugs, readability issues, and edge cases. I’ll paste the diff below. | zApbjQWOBc / Nj0qDWMRm7 |
| SoftwareEngineer | swe_debug | code | Debug a stack trace | Help me debug a stack trace — I’ll paste it below. Walk through it and point to the likely root cause. | NPQLBdf6b2 / /Z4/IDfYeA |
| SoftwareEngineer | swe_tests | code | Test my function | I’ll paste a function next. Ask me the language and test framework if unclear, then write unit tests covering the happy path and the edge cases that matter. | IW02c5YV6K / GGLE8uRn4g |
| SoftwareEngineer | swe_refactor | squaresFour | Plan a refactor | Give me a step-by-step framework for planning a module refactor: how to sequence changes safely and what to test at each stage. | wFprkIpXqt / 7GCvHA5do9 |
| SoftwareEngineer | swe_explain | lightbulb | Explain a code pattern | I keep running into a code pattern and want to understand it. I’ll paste an example — explain what it does and when to reach for it. | XUemf/Tsxk / /27ZdOlSoP |
| Engineering | eng_spec | files | Debug unexpected behavior | I’m seeing unexpected behavior or errors in a system. Help me work through it systematically — I’ll share details on what’s happening. | jI1YX71gDm / EC5mp/ojai |
| Engineering | eng_troubleshoot | lightbulb | Evaluate architecture tradeoffs | Help me compare engineering design options. I’ll describe two approaches; weigh the tradeoffs and tell me which you’d pick and why. | +5F39RhvzJ / DVwmRPkwdJ |
| Engineering | eng_calc | chartLine | Plan an eng project | Help me scope an engineering project: phases, dependencies, and risks. | 7l2Q3afHt9 / U22D2u+7yn |
| Engineering | eng_scope | calendarBlank | Review my design spec | Review my engineering design spec for gaps, unstated assumptions, and failure modes. I’ll paste it below. | D902pBVuIt / nprRTRouBF |
| Engineering | eng_tradeoffs | squaresFour | Draft a technical doc | Help me write a technical document — an RFC, design doc, or runbook section. | nGujgI3Ygu / U2sDX/og9N |
| Product Management | pm_prd | files | Build a PRD template | Create a one-page PRD outline template with sections for problem statement, goals, scope, and success metrics | hsPMc7m3Nj / MGqbo/jEtS |
| Product Management | pm_backlog | squaresFour | Prep a stakeholder update | Help me prep a stakeholder update — what to lead with and what questions to expect. | kdtq0q1erT / eUCFSvDTnZ |
| Product Management | pm_ac | pencil | Prioritize my backlog | Give me a framework for prioritizing backlog items by impact and effort, and show me how to spot the easy wins. I’ll paste my items next. | whxze0azWR / sNXmohXjBq |
| Product Management | pm_metric | chartLine | Write acceptance criteria | Turn my user story into Given/When/Then acceptance criteria — I’ll paste it below. Show me one example first, then write the rest. | vk9RhziZdL / ZxhgPKGOTk |
| Product Management | pm_update | chatsCircle | Investigate a metric shift | A key metric moved unexpectedly. I’ll share the metric, the change, and timeframe; help me list plausible causes and how to test each one. | oOtu+7ZBLc / acWW315PpH |
| Human Resources | hr_jd | person | Draft a job description | Draft a job description — I’ll share the role title and key details. | A0KOo1PuQv / bZ9KsGf3EG |
| Human Resources | hr_interview | chatsCircle | Interview questions from JD | Draft behavioral and role-specific interview questions. I’ll paste the job description below. | V46uwF2QKb / fo12EgIxQ2 |
| Human Resources | hr_onboarding | calendarBlank | Plan an onboarding checklist | Help me build a 30-day onboarding checklist for a new hire on my team. | 8D3mephZ0Y / 78SRtbTqHI |
| Human Resources | hr_conversation | chatsCircle | Prep a tough employee talk | I need to have a difficult conversation with an employee. I’ll describe the situation; help me plan what to say and anticipate how it might go. | X23z11ToUx / WFr5Md3LFC |
| Human Resources | hr_policy | files | Polish an HR policy draft | I’ll paste an HR policy draft below — please review it for clarity, coverage gaps, and anything employees might misread or misapply. | XVp5P+fJAL / wpRfkrtwKC |
| Finance | fin_forecast | chartLine | Explain a finance concept | Give me a quick-hit explanation of one tricky finance concept — like DCF, accrual accounting, or working capital — with a concrete example. | bKY3XV8bLH / WBB9SynFwv |
| Finance | fin_variance | chartLine | Draft a board memo | Draft a one-page board memo for quarterly financial results. I’ll share the headline numbers — structure the narrative around them. | Al+2UJn0fa / N5sv3E6KBl |
| Finance | fin_memo | files | Frame a budget variance | Give me a leadership-ready explanation framework for a budget-to-actual variance. | OlUz+cTPHP / mfB6ZBXrWZ |
| Finance | fin_stress | lightbulb | Stress-test my model | I’ll paste my financial model below. Stress-test the key assumptions and tell me which ones the output is most sensitive to. | AOt6Q2hQVT / OtQwcMfWVM |
| Finance | fin_explain | books | Plan an annual budget cycle | Help me map out a structured annual budget process — key phases, timing, who owns what, and common failure points to avoid. | JLeEBrmTLQ / kLZ+dNE3vR |
| Marketing | mkt_copy | pencil | Plan a campaign calendar | Help me plan a campaign calendar for the next quarter — channels, cadence, milestones. | LfaLyyAW8v / yiJ2Xv8I3b |
| Marketing | mkt_launch | presentation | Explain attribution models | Walk me through the main marketing attribution models — first-touch, last-touch, linear, time-decay — and when each one makes sense. | pnIuF3mAci / u1nE4xvRzb |
| Marketing | mkt_lp | pencil | Campaign copy variants | Give me three copy variants for a campaign — I’ll paste my brief and CTA below. Try different angles (urgency, aspiration, social proof). | P8Pu8RIEkd / N9JRnotfhj |
| Marketing | mkt_calendar | calendarBlank | Tighten my landing page | Review my landing-page copy and tighten the headline, sub, and CTA — I’ll paste it below. | sAH3SxwfcQ / iVtN4Ekqly |
| Marketing | mkt_funnel | chartLine | Find my funnel drop-off | Help me find where my marketing funnel is leaking. I’ll paste my stage-by-stage numbers — tell me the biggest drop-off and likely causes. | +z1Ehk864m / FWCJT/vKkV |
| Sales | sal_outreach | pencil | Prep for a discovery call | Help me prep for a discovery call — questions to ask and traps to avoid. | Y/vx7nLNtS / Ed4oKkPn9Y |
| Sales | sal_discovery | chatsCircle | Draft a cold outreach email | Draft a cold outreach email for me. If I haven’t shared them, ask for: who I’m targeting, what I’m selling, and the hook. Then write a short, specific email. | bIyvdkPpW5 / L82BbDfgyl |
| Sales | sal_objection | lightbulb | Handle a sales objection | Help me respond to a sales objection without sounding defensive — I’ll share what the prospect said. | rAf5UyJl8O / CDGjmGAJcZ |
| Sales | sal_pitch | presentation | Review my sales pitch | Review my sales pitch and flag where it loses momentum or sounds generic — I’ll paste it below. | lqwlBMZyov / eGJFCjfOCO |
| Sales | sal_account | squaresFour | Map an account plan | Help me map an account plan for a target customer — stakeholders, blockers, next steps. | pDA530OENq / 5FRpr/k+Z1 |
| Operations | ops_map | squaresFour | Plan a rollout | Help me plan the rollout of a process change — sequencing, owners, comms. | tWI4LwbBpv / 6mECp59iis |
| Operations | ops_sop | files | Draft an SOP | Draft a standard operating procedure for a process I’ll describe (e.g., onboarding a vendor) — steps, owners, and checkpoints. | 30ip9v3tZL / Qp1pAAwEL8 |
| Operations | ops_bottlenecks | clock | Draft a vendor RFP | Create an RFP template I can fill in for a vendor. Include sections for scope, requirements, evaluation criteria, and timeline. | kcDSNuG6U/ / 7ZWE+v/Zjn |
| Operations | ops_rollout | calendarBlank | Map & fix a process | I’ll describe a process and you’ll map it step by step, flag where it breaks down, and suggest fixes. | VYNR7Ewy69 / cc0RUmXn1B |
| Operations | ops_rfp | files | Explain approval workflows | Explain how to design an approval workflow that scales — covering sequential vs. parallel approvals and how to keep it from becoming a bottleneck. | Ow0lyar+J/ / 48bmSb2Weq |
| Data Science | ds_explore | chartLine | Boost model performance | Walk me through a framework for diagnosing and improving ML model performance. | UdbAYzep45 / HCtWJ4PfvT |
| Data Science | ds_model | code | Explore my dataset | I’ll paste my dataset (or describe its columns) below — then help me figure out what to look at first and which plots to start with. | 53IQphKHIU / W6J0gd/X9g |
| Data Science | ds_eval | chartLine | Read my eval metrics | I’ll paste my evaluation results below. Help me interpret what the metrics mean and suggest what to try next. | +eCdFutY11 / plJDIBmBGT |
| Data Science | ds_viz | presentation | Pick the right chart type | Walk me through how to choose the right chart for a data science result. | H/dEo4vSUv / p33uKUDXaM |
| Data Science | ds_explain | lightbulb | Pick a concept to explain | Pick one foundational stats or ML concept and explain it clearly — what it is, why it matters, and a small worked example. Then ask if I want another. | bZY0tSFMcF / PQA/PDYqMy |
| Design | des_crit | palette | Explore visual directions | Help me brainstorm visual directions for a brand or feature — moodboard feel, color palette, and typography. | x4cwIh3l71 / qgCGqdOcRx |
| Design | des_directions | palette | Plan a usability test | Help me plan a quick usability test — tasks, what to watch for, how many participants. | vGTLz1R2QC / 4/679QeFQI |
| Design | des_microcopy | pencil | Critique my mockup | Critique the UI mockup I’m about to share — flag issues with hierarchy, spacing, and anything that reads as confusing. | r1qge9393a / f7AWf16oIN |
| Design | des_audit | binoculars | Write microcopy for a UI | Write microcopy for a UI element I’ll describe — buttons, empty states, error messages. Ask what tone fits our product. | grxa9AXRZV / DPVjM7Lu5M |
| Design | des_usability | clock | Find friction in my flow | Audit a user flow for friction, dead ends, and unclear steps — I’ll describe or paste the steps. | LntqzQpNrX / bim4bz94uW |
| Scientist | sci_design | dna | Interpret my results | I’ll paste my results below. Help me interpret what they show, what they don’t show, and how to frame them accurately. | sl9SgqEbQQ / 759+t9nC8g |
| Scientist | sci_methods | files | Design an experiment | Help me design a controlled experiment to test a hypothesis — I’ll describe it next. Include controls, variables, and methodology. | LUIXrjfc8K / Dk2JYoXboY |
| Scientist | sci_interpret | lightbulb | Abstract from notes | Draft a structured scientific abstract from my bullet points. I’ll paste my key findings, methods, and conclusions — you handle the framing. | 7YNS3Brah9 / /fmoo1u1GL |
| Scientist | sci_abstract | pencil | Methods section feedback | Review my methods section for clarity, reproducibility, and missing details. I’ll paste it next. | uXnlgzzwt4 / CPkdt3yYC/ |
| Scientist | sci_explain | chatsCircle | Simplify my method for outsiders | I need to explain a scientific method to a non-expert audience. I’ll describe it — help me draft a plain-language version with one good analogy. | 144iuH/PdL / NARHFZvkIL |
| Legal | leg_summarize | gavel | Flag contract risks | I’ll paste a contract below. Flag the clauses that carry the most risk for my side and briefly explain why each matters. | L1Fm2JNz6q / oa2BVYu5xC |
| Legal | leg_clause | gavel | Draft contract clause | Draft a contract clause (e.g. indemnity, NDA, limitation of liability) in plain language. | 5hwWK48bs8 / DPkqcvBVSG |
| Legal | leg_compare | files | Summarize a contract | Summarize the contract I’ll paste below — key obligations, deadlines, and any red flags or unusual clauses. | a7j0mz6myW / 59ZZ2Jl+1f |
| Legal | leg_risk | binoculars | Define a legal term | Explain a legal concept in plain English — I’ll name it; cover when it typically comes up and how it affects the parties involved. | hRRbANJFAk / IPc+01hwaS |
| Legal | leg_explain | lightbulb | Respond to a legal demand | Help me respond to a legal demand letter. I’ll describe the type of demand and our position; draft a measured opening response. | R+PcigaQot / z4HwdH2nqS |
| Student | stu_explain | graduationCap | Make a study plan | Help me make a study plan for an exam — what to cover each day and how to test myself. | nrvy7yZK7M / pLJvmpJKk5 |
| Student | stu_quiz | books | Break down a concept | Pick a concept I’m likely struggling with and explain it like it’s my first time | GuZUAqZVJU / ZzcaJiVk/P |
| Student | stu_essay | pencil | Outline my essay | Help me outline an essay — thesis, body sections, and what each should cover. I’ll paste my essay prompt or topic next. | OHZHdhvGFN / R3BLKrsGF/ |
| Student | stu_plan | calendarBlank | Quiz me on my notes | I’ll paste my notes below — quiz me with short questions, then tell me what I got wrong and why. | bwj+Wa1vhn / zkhvsiikNQ |
| Student | stu_check | lightbulb | Debug my reasoning | I’ll paste my answer below. Point out where my reasoning goes wrong — explain the flaw, don’t just give me the right answer. | oIy6iajp5C / yjs40GHhs/ |
| Founder | fnd_update | pencil | Map the competitive landscape | I’ll describe what I’m building in one line. Map the competitive landscape: key players, how they’re positioned, and where I can differentiate. | T33X2yu4SS / Pi67tmS3R6 |
| Founder | fnd_landscape | binoculars | Stress-test my business model | Poke holes in my business model — where does it break, and what would an investor push on? I’ll describe it below. | Eajr9gyb0U / qs0MJWQguI |
| Founder | fnd_stress | lightbulb | Plan next quarter | Help me prioritize next quarter. I have a small team and limited runway — ask what we’re building and our top constraint, then propose a focused plan. | uQE85KFkH5 / Y1OjFxThXs |
| Founder | fnd_plan_eng | chartLine | Plan an eng project | Help me scope an engineering project: phases, dependencies, and risks. | 7l2Q3afHt9 / U22D2u+7yn |
| Founder | fnd_code_pattern | code | Explain a code pattern | I keep running into a code pattern and want to understand it. I’ll paste an example — explain what it does and when to reach for it. | XUemf/Tsxk / /27ZdOlSoP |
| Writer | wri_edit | pencil | Find article angles | Brainstorm 4-5 angles for an article, with a punchy one-line hook for each. I’ll share the topic next. | V+LrNK0onT / 2w5eolTUkI |
| Writer | wri_angles | lightbulb | Polish my draft’s clarity | Edit my draft for clarity and flow — keep my voice, cut anything that doesn’t earn its place. I’ll paste it next. | yMSUWn+lF5 / 8lqt0g5plH |
| Writer | wri_opening | pencil | Write a first draft | Write a first draft from my notes or brief. Match the tone and length I describe. Here’s what I’m working with: | oTwqC8GnFi / BOiU9vOJoe |
| Writer | wri_outline | squaresFour | Match a writing style | I’ll paste a writing sample, then share my draft. Analyze the sample’s voice, sentence rhythm, and tone — then rewrite my draft to match it. | +EKGekH4j6 / 3+wps1lojF |
| Writer | wri_voice | chatsCircle | Structure long-form writing | What’s the best way to structure a long piece — essay, article, or argument? Walk me through how to build an outline that holds together. | hDVL6rV47T / Ni4Ll6RHIS |
| Educator | edu_lesson | books | Build a lesson plan | Build a lesson plan for a topic I’ll share — include learning objectives, at least two activities, and a quick check for understanding. | YNviPDNbFs / tovhPLA5dV |
| Educator | edu_problems | graduationCap | Explain a concept simply | Help me explain a concept to my students. I’ll share the concept and grade level — give a clear explanation and one analogy they’ll relate to. | mdFGZpne5X / s3ofnPaPlk |
| Educator | edu_rubric | files | Diagnose a student misconception | My students keep getting one concept wrong in the same way. I’ll describe what they do — help me diagnose the misconception and how to reteach it. | Ta6zu8le38 / FaF8CkhJey |
| Educator | edu_explain | lightbulb | Build a problem set | Create a practice problem set going easiest to hardest. I’ll share the subject and grade level. | ep/f5l/Sak / 0w005MhJIm |
| Educator | edu_feedback | chatsCircle | Give student feedback | I’ll paste a piece of student work next. Give me a constructive feedback framework, then apply it once I share. | tO6RMkz5lT / BaJunrP67K |
| Consultant | con_deck | presentation | Prep for a client meeting | Help me prep for a client meeting — agenda, the questions to drive, likely pushback. | z+3A8Hr2nF / GeTE30KFyq |
| Consultant | con_proposal | files | Crack a client case | I’ll paste a business case — then help me map the core issue tree, key hypotheses, and the data that would prove or kill each one. | TcZazFieTF / zlGjHiK/E3 |
| Consultant | con_case | lightbulb | Build a consulting deck | Give me a consulting deck structure — executive summary through recommendations — with a note on what to put on each slide. | wQXiDXmjd5 / 0A8Qa2Siv+ |
| Consultant | con_scope | squaresFour | Scope an engagement | Help me scope a consulting engagement — recommend phases, key deliverables, and where the main risks typically sit. | ulVZt0OKLC / pQ5vWqowS8 |
| Consultant | con_meeting | chatsCircle | Explain a consulting framework | Walk me through the most useful consulting frameworks — MECE, issue trees, hypothesis-driven problem solving — and when to reach for each. | uFPkS//I8W / 7IQgds8u1T |
| Researcher | res_lit | binoculars | Survey the literature | Help me survey the literature on a topic I’ll share — map the key papers, name the active debates, and point to gaps worth exploring. | XZO2PtcKAh / j2V9tuGQMF |
| Researcher | res_method | files | Design a research study | I want to design a study. I’ll share my research question — then help me choose variables and controls and flag threats to validity. | 7pfPwxrrdn / LCDzK/Wmle |
| Researcher | res_summary | books | Draft a grant paragraph | Give me a reusable grant-application paragraph template for a research proposal — I’ll swap in my project details. | 9I7DPE4o5c / qb39ZzVvI2 |
| Researcher | res_grant | pencil | Summarize a paper | I’ll paste a paper below. Summarize it covering: contribution, method, key results, and what it doesn’t show or can’t claim. | 2lvUeg0WXQ / Pq3S7RhbOg |
| Researcher | res_design | squaresFour | Review my research design | Critique my study methodology the way a peer reviewer would — flag weak points, assumptions, and gaps. I’ll paste my methods section below. | 7n48aLMqgL / IeG8gVFVXd |
| Healthcare | hc_lab | dna | Think through a differential | Think through a differential with me for a presentation I’ll describe — for learning, not medical advice. | G9Brin1cKc / De6guqT+EO |
| Healthcare | hc_paper | books | Draft a patient handout | Draft a one-page patient handout on a condition I’ll name (default to hypertension if I don’t) — plain language, non-alarmist, for a general adult audience. | 2fp/G+mLiJ / rAA3nJCe8M |
| Healthcare | hc_handout | files | Prep a difficult conversation | Help me prepare for a difficult conversation with a patient or family — breaking bad news, goals of care, or a family disagreement. | pkwMvZoVjz / BNh7qKasB4 |
| Healthcare | hc_differential | lightbulb | Decode a lab result | I’ll paste a lab result below — explain it in plain language I can share with a patient. | grbHHDHZqY / DWWXHh/T+l |
| Healthcare | hc_conversation | chatsCircle | Summarize a clinical paper | Summarize a clinical paper for me — population, intervention, outcome, and key caveats. I’ll paste it below. | JPZdPHiWn8 / UEWQgp/HxR |
| Other | oth_brainstorm | lightbulb | Brainstorm with me | Brainstorm ideas with me — I’ll tell you the topic and you push back where it helps. | WkPQRKGkjp / 1vamg6v77B |
| Other | oth_draft | pencil | Explain, then quiz me | Explain compound interest (or any topic I name) as simply as possible, then ask me a question to check I’ve understood it. | e0/BuYt/A3 / +BBBpHG5oH |
| Other | oth_explain | chatsCircle | Draft something for me | I need a draft — I’ll describe what it is and who it’s for. Ask me for any details you need, then write a first version I can edit. | 2ZtFgxDAvp / AD4DjObGNz |
| Other | oth_week | calendarBlank | Plan my week | Help me plan my week. Here are my tasks (replace with yours): finish report, schedule dentist, prep for Tuesday meeting | 6wdkHJyrN6 / RDbJYdDpK8 |
| Other | oth_decide | squaresFour | Weigh a hard decision | I’m weighing a hard decision. I’ll describe it; ask me one question at a time to clarify what matters, then help me see the tradeoffs. | QworyB/b// / bkMZquKp1n |
