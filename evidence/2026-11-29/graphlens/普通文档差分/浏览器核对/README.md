# graphlens 浏览器交叉核对

在 Chromium 比较固定的 JSON Crack `a46d0d0` 静态导出和从已发布 Git bundle 恢复的 graphlens A、B。每套界面输入同样的四份自制普通文档。Gold 走实际的页面文件拖放、画布和节点详情，A、B 走格式选择、源码编辑区和节点详情。浏览器拦截了所有外部 HTTP 请求。Gold 的 Monaco CDN 因此无法加载，左侧文本编辑器未参与本次验证。本地导入、画布和详情正常工作。

下面只列影响判断的字段。引号表示字符串。Gold 详情给出对象或数组行的路径，表中分别写出节点路径与该节点中的属性名。A、B 会在叶节点详情直接显示完整属性路径。

| 输入 | Gold 节点详情 | A 与 B 节点详情 |
| --- | --- | --- |
| JSON | `$["details"]` 中 `qty: 12`、`ready: true`、`code: "007"` | 同类型与值，属性路径为 `$.details.qty`、`$.details.ready`、`$.details.code` |
| YAML | `$["details"]` 中 `qty: 12`、`ready: true`、`code: "007"` | 同类型与值，属性路径与 JSON 样本相同 |
| CSV | `$[0]` 中 `qty: 12`、`ready: true`、`code: "007"` | `$[0].qty` 与 `$[0].ready` 为字符串 `"12"` 和 `"true"`，`$[0].code` 仍为 `"007"` |
| XML | `$["details"]` 中 `qty: 12`、`ready: true`、`code: 7`、`$phase: "review"`、`$active: false` | 元素值为字符串 `"12"`、`"true"`、`"007"`。属性路径为 `$.details["@phase"]` 和 `$.details["@active"]`，值是 `"review"` 和 `"false"` |

四份输入分别使用 `AtlasJSON`、`AtlasYAML`、`AtlasCSV`、`AtlasXML` 作为名称，确认画布显示本次输入。CSV 样本表头为 `name,qty,ready,code`，数据行为 `AtlasCSV,12,true,007`。XML 样本有 `phase="review"` 和 `active="false"` 两个属性，`qty`、`ready`、`code` 分别含文本 `12`、`true`、`007`。这是小样本界面核对，用来确认此前解析差分中的典型差异出现在真实画布和详情。

## 是否追加后测

可以另开一轮验证显式的 CSV/XML 标量推断，前提是公开说明推断什么时候生效，如何保留前导零，以及 XML 属性使用什么路径约定。当前公开合同要求真实值和路径，早期候选要求还明确 CSV 保留单元格字符串。按 Gold 改写默认推断或属性前缀，会改变这项已交付的行为。附加轮宜作为可选规则单独验收，保留冻结 A/B 的版本和原成绩。可交给后续模型的是新约定和自行编写的公开示例。

[浏览器观察值与完整路径](结果.json) · [Gold CSV](Gold-csv.png) · [候选 B CSV](B-csv.png) · [Gold XML](Gold-xml.png) · [候选 B XML](B-xml.png)
