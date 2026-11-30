# 产品驱动的客体工具与 Git 检查点

已在同一个独立 WSL2 客体中验证从宿主发送选定提交、让 Pi 的四个真实 SDK 工具读写、把新检查点返回宿主。整个往返调用模型 0 次。A1/A2 在线效果留待对应产品会话验收。[实测输入输出 SHA 和负对照](environment/product-handoff.json)

## 宿主入口

本机运行目录为 D:/Desktop/Courses_27/SE/Software-factory/.isolated/a0-independent-wsl，归档脚本在 runner/。实际注册的发行版、位置与初始预检记录位于本机运行目录的 instance.json。停止后可以运行 python resume-guest.py 恢复隔离边界。

1. 产品协调器从真实会话取得已授权候选仓和当前 checkpoint。由受信任的产品协调器生成唯一 slot，格式为小写字母开头、最多 48 个小写字母／数字／连字符。执行以下命令，成功时读取租约。一个客体同时承载一个目标、一个活动 slot。

~~~text
python reserve-product.py --session SLOT --arm A1 --target shortmark
~~~

2. 协调器在宿主 product-exchange/SLOT/candidate.git 建立专属 bare 仓，登记输入到 refs/heads/product。可信协调器可使用下面的 Git 命令登记产品已经授权的 SHA。路径、源仓和 slot 必须来自产品会话，代理工具参数不得指定宿主路径。

~~~text
git init --bare product-exchange/SLOT/candidate.git
git --git-dir=product-exchange/SLOT/candidate.git fetch --no-tags AUTHORIZED_PRODUCT_REPO SOURCE_SHA
git --git-dir=product-exchange/SLOT/candidate.git update-ref refs/heads/product SOURCE_SHA 0000000000000000000000000000000000000000
git --git-dir=product-exchange/SLOT/candidate.git rev-parse "refs/heads/product^{tree}"
python guest-handoff.py import --slot SLOT --expected-commit SOURCE_SHA --expected-tree SOURCE_TREE
~~~

客体产物在 /work/SLOT。传输只封装指定 commit 与该 tree 的 tree/blob 对象，不带历史提交或已删除文件。单一深度的浅克隆保留输入提交和 tree 的真实 SHA。同 SHA、同 tree、且客体干净时允许重复导入。已改变的源引用、脏工作树、Git 外链依赖及不匹配注册均拒绝。

3. 产品的 Chief／worker 依据真实线程、计划与授权执行。由宿主的官方 Pi 承载原生 provider 会话，使用锁定模型和配置。宿主注册由下列模块导出的四个 ToolDefinition，所有执行直接进入客体。模型凭证保留在宿主 Pi，客体网络仅回环，不包含 Windows 驱动器或 Vault。

~~~js
import { productGuestTools } from './product-guest-tools.mjs'
const tools = await productGuestTools(slot)
~~~

工具为 read、write、edit、bash。相对路径以 /work/SLOT 为根；read 也可访问 /public/ 已投放公开件。bash 的 cwd 是 /work/SLOT。shell 可以访问当前非特权客体能访问的系统工具及依赖；每目标占用完整客体。其 cwd 不能用作同一客体内并行多仓的安全边界。如 A2 需要并行执行且要求工人彼此不能读写，必须分配独立隔离客体。共享租约的所有工具调用必须在产品完成会话停工／排空以后才允许释放或换仓。

4. 每次真实产品 checkpoint 前，协调器排空该 slot 上未完成的命令/后台候选作业。当前实现要求客体 HEAD 等于已登记的父提交，由本工具记录工作树差异；产品协调器须处理候选在客体中另行创建提交的情况。导出的提交在专属 bare 仓，宿主无需 checkout 或运行候选。

~~~text
python guest-handoff.py export --slot SLOT --expected-commit SOURCE_SHA --label "Product checkpoint"
git --git-dir=product-exchange/SLOT/candidate.git rev-parse refs/heads/product
git --git-dir=product-exchange/SLOT/candidate.git rev-parse "refs/heads/product^{tree}"
~~~

命令成功返回 JSON 字段 op、slot、parent、hostCommit、guestCommit、hostTree、guestTree、packSha256、packBytes、utc。产品须校验两个 commit、两个 tree，并将回执绑定现有 session/thread/checkpoint。写归档以父 SHA 做 compare-and-swap；完成后用旧父再次导出会失败。其他产品进程如需使用，按授权从此 bare 仓 fetch 该新提交。宿主处于并发更新时，应在产品内部处理引用冲突。

5. 工具句柄及会话均已停用，并且工作树干净、客体／宿主／上次回执 SHA 三者一致，才释放。

~~~text
python release-product.py --session SLOT
~~~

同一目标另起正式评测须生成新 slot。归档的 A0 运行和离线测试 slot 不作为产品会话的输出。

## 已验证的往返

源 commit 3764ede5011f1407e796b4762ff58bf1e3dd162b 与 tree 22f433e344ecd806d86b71c68a9a8d99eb54dc25 在两端一致。重复导入成功；客体 git cat-file 无法读取仅存在于宿主祖先提交的测试 marker blob。Pi SDK 从候选仓读取 contract.txt，实际写入和编辑 checked.txt，并通过 bash 核对 cwd。导出后两端 commit 同为 38695df6034b517cd9e67d965d8fb2e5b114282a，tree 同为 f198e646ddf6403c62bcd27e99daa464f80d27e4。已核实导出提交的父 SHA、编辑后的 blob 内容、过期父 SHA 拒绝和租约释放。proof-product-handoff.py 是这条离线证明的可重放入口。
