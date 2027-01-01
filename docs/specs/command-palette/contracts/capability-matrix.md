# 命令面板能力矩阵（v1）

> 本文件是 `packages/core` 能力注册表在 v1 的可读投影。注册表是 `id`、`effect`、按表面 `mode` 的 `surfaces` 与 `runtimeAvailability` 的权威声明；本矩阵 MUST 与注册表、CLI 命令、助手工具、命令面板动作及测试在同一变更中同步。矩阵覆盖 v1 三端能力，包括模板导出等 CLI 专属能力（Web 端 `unavailable`）与 Agent 导入工作流（`server-http` 可用、`browser-static` 不可用、`demo` 模拟）；各能力在 Web 端的可用性见运行时表。

## 模式图例

| mode | 含义 |
| --- | --- |
| `direct` | 直接执行；只读或无需交互确认 |
| `confirm` | 命令面板内单步确认后执行；v1 仅用于打印当前预览 |
| `assistant-approval` | 助手审批卡确认后执行 |
| `handoff` | 打开规范页面、表单或对话框；由目标表面完成确认/写入 |
| `launch` | 启动助手新对话；后续写入仍走助手审批 |
| `unsupported` | 不支持或属于边界外 |

## 表面角色

- **CLI**：完整确定性表面，覆盖模板/版本/元数据/导入导出、批量、打印、库存、设备、诊断读取、数据目录配置与 Agent 导入；通过 named IPC 访问 DEVD，不直接读写数据目录。
- **AI 助手**：自然语言表面，只读工具加 7 个审批写入工具；不注册 shell、文件系统、数据目录、归档、备份、删除或清空历史工具。
- **命令面板**：键盘优先的启动与导航表面；执行只读或单步确认动作，复杂与破坏性动作只做 `handoff`，AI 只做 `launchAI` 交接，不复制第二套表单或聊天界面。

## v1 命令面板顶级动作目录

| 分组 | 动作 | capability id | kind | effect | mode | 说明 |
| --- | --- | --- | --- | --- | --- | --- |
| 导航 | 打开首页 / 模板 / 画布 / 库存 / 系统 | `ui.navigation` | `navigate` | `read` | `direct` | 打开规范路由 |
| 导航 | 打开助手 | `ui.navigation` | `navigate` | `read` | `direct` | 打开或聚焦当前助手表面，不创建新对话 |
| 搜索 | 搜索页面、命令、模板、物料、最近模板 | `ui.search` | `search` | `read` | `direct` | 只读权威记录；不搜索 artifact、打印历史、助手历史对话 |
| 设备 | 刷新打印机列表 | `device.list_probe` | `run` | `device` | `direct` | 只读；显示结果或分类错误 |
| 设备 | 探测当前设备 | `device.list_probe` | `run` | `device` | `direct` | 只读；与助手共享 10 秒探测节流 |
| 设备 | 打开设备抽屉 | `device.select` | `run` | `read` | `direct` | UI 上下文动作；切换设备选择 |
| 打印 | 打印当前预览… | `print.single_preview` | `run` | `device` | `confirm` | 无预览不出现；有预览但未选设备或路径不可用时禁用并说明原因，提供打开设备抽屉或 `/system?panel=settings` 入口 |
| 模板 | 导入模板包… | `template.import_package` | `handoff` | `write` | `handoff` | 选择 JSON → 校验 → 模板表面导入预览确认 |
| 库存 | 新建物料 | `inventory.save_material` | `handoff` | `write` | `handoff` | 打开 `/inventory/new`；不在面板保存 |
| 模板 | 打开模板归档 | `template.lifecycle` | `handoff` | `destructive` | `handoff` | 打开 `/system?panel=archived-templates`；不归档/删除 |
| 库存 | 打开库存归档 | `inventory.archive` | `handoff` | `destructive` | `handoff` | 打开 `/inventory?archived=1`；不归档/删除 |
| 系统 | 打开应用设置 | `system.app_settings` | `handoff` | `write` | `handoff` | 打开 `/system?panel=settings`；不内联切换 |
| 系统 | 打开数据存储 | `system.data_directory` | `handoff` | `destructive` | `handoff` | 打开 `/system?panel=data-storage`；不备份/恢复/导入 |
| 系统 | 打开诊断日志 | `system.diagnostics` | `handoff` | `destructive` | `handoff` | 打开 `/system?panel=diagnostics`；不导出/清理 |
| 系统 | 打开 AI 助手配置/用量 | `system.ai_settings` | `handoff` | `destructive` | `handoff` | 打开 `/system?panel=assistant`；不展示/修改密钥 |
| AI | 向助手提问… | `assistant.conversation` | `launchAI` | `write` | `launch` | 创建新对话并提交 prompt/附件/上下文；后续业务写入按助手审批 |

`effect` 是能力本身的最高影响级别；`handoff` 动作只打开目标表面，实际执行仍由目标表面确认。顶级动作目录列出独立命令；`assistant.conversation` 是唯一顶级 AI 启动入口，`template.generate_candidate` 与 `assistant.attachment` 的 `launch` 由 AI 模式承载，不重复列为独立命令。

v1 命令面板 MUST NOT 内联提供：新建/编辑物料、库存调整、画布编辑、版本历史、批量表、归档/删除、数据目录授权/切换、备份/恢复、整库 ZIP 导入导出、诊断清理、助手历史清空、provider 配置/密钥表单、模板导出、artifact 预览/查看、Agent 导入。

## v1 handoff 目录

| 目标 | 入口分类 | 触发方式 | capability id | 目标定位契约 | 说明 |
| --- | --- | --- | --- | --- | --- |
| 模板导入确认（顶级命令） | 顶级命令 | “导入模板包…” | `template.import_package` | `PaletteHandoffState` → `/templates` 导入预览；文件不放入 URL | 选择 JSON → 校验 → 展示名称、尺寸、字段与目标存储，用户确认才保存 |
| 模板导入确认（文件路由） | 文件路由 | 模板包 JSON | `template.import_package` | `PaletteHandoffState` → `/templates` 导入预览；文件不放入 URL | 校验后展示名称、尺寸、字段与目标存储，用户确认才保存 |
| 模板批量表 | 详情上下文 | 模板详情 | `batch.organize` | `/templates?templateId=<id>&panel=batch`（模板路由消费 `templateId` 选择与 `panel=batch` 聚焦） | 聚焦所选模板批量表；不应用行、不打印 |
| 模板批量表（批量预览/打印） | 详情上下文 | 模板详情 | `batch.preview_print` | `/templates?templateId=<id>&panel=batch`（模板路由消费 `templateId` 选择与 `panel=batch` 聚焦） | 聚焦批量预览/打印；不执行批量打印 |
| 画布编辑 | 详情上下文 | 模板详情 | `template.edit_canvas` | `/canvas?source=user-template|preset-template&templateId=<id>`（现有） | 打开对应模板来源；不修改画布 |
| 版本历史 | 详情上下文 | 用户模板详情 | `template.version_history` | `/canvas?source=user-template&templateId=<id>&panel=versions`（现有） | 展开版本历史；不恢复版本 |
| 新建物料 | 顶级命令 | “新建物料” | `inventory.save_material` | `/inventory/new`（现有） | 打开新建表单；不保存物料 |
| 编辑物料 | 详情上下文 | 物料详情 | `inventory.save_material` | `/inventory/<id>`（现有） | 打开物料详情；不保存物料 |
| 库存调整卡 | 详情上下文 | 物料详情 | `inventory.adjust` | `/inventory/<id>?panel=adjustment` | 聚焦库存调整卡；不提交调整 |
| 绑定/打印卡 | 详情上下文 | 物料详情 | `inventory.binding_print` | `/inventory/<id>?panel=bindings|print` | 聚焦对应卡片；不提交绑定或打印 |
| 模板归档管理 | 顶级命令 | “打开模板归档” | `template.lifecycle` | `/system?panel=archived-templates` | 聚焦“模板归档”卡；不归档、恢复或删除 |
| 库存归档筛选 | 顶级命令 | “打开库存归档” | `inventory.archive` | `/inventory?archived=1` | 启用已归档筛选；不归档、恢复或删除 |
| 应用设置 | 顶级命令 | “打开应用设置” | `system.app_settings` | `/system?panel=settings` | 聚焦“应用设置”与相邻“默认打印参数”卡；不写设置 |
| 数据存储 | 顶级命令 | “打开数据存储” | `system.data_directory` | `/system?panel=data-storage` | 聚焦“DEVD 数据存储”或“本地数据目录与备份”卡；不执行备份/恢复/导入 |
| ZIP 数据归档 | 文件路由 | ZIP 数据归档文件 | `system.data_directory` | `/system?panel=data-storage` | 只提供 handoff，不解析/不导入；文件不放入 URL |
| 诊断日志 | 顶级命令 | “打开诊断日志” | `system.diagnostics` | `/system?panel=diagnostics` | 聚焦“诊断日志”卡；不导出或清理 |
| AI 助手配置/用量 | 顶级命令 | “打开 AI 助手配置/用量” | `system.ai_settings` | `/system?panel=assistant` | 聚焦“AI 助手”卡；不展示/修改密钥 |

`template.save` 的 palette `handoff` 复用 `template.edit_canvas`/`template.import_package` 目标；`template.generate_candidate` 与 `assistant.attachment` 的 palette `launch` 由 AI 模式/`assistant.conversation` 承载，不单独登记 handoff 行；共享文件路由器负责把 JSON 模板包分派给 `template.import_package`、把 ZIP 分派给 `system.data_directory`；`preview.artifact` 在 palette 为 `unsupported`，模板预览由 `template.search` 详情展示。

非可序列化上下文（例如模板包 `File`）MUST 通过命名的 `PaletteHandoffState` 传递：由工作台 shell 在内存中持有，按目标匹配、消费一次后清除，新的 handoff 会覆盖旧值；整页刷新、取消或交接失败后丢弃，不写入 URL、IndexedDB、日志或审计。`/templates?templateId=<id>&panel=batch`、`/inventory?archived=1`、`/inventory/<id>?panel=adjustment|bindings|print`、`/system?panel=settings|data-storage|diagnostics|assistant|archived-templates` 的 query/panel 定位属于本主题实现范围；`templateId` 沿用现有 `/templates` 与 `/canvas` 参数名，`/canvas` 与 `/inventory/new`、`/inventory/<id>` 已存在。

## 能力矩阵

| capability id | 能力 | effect | CLI | AI 助手 | 命令面板 | 覆盖/说明 | 统一规则 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `template.search` | 模板 · 搜索/查看模板与字段 | `read` | `direct`：`template list`、`template show`、`templates` | `direct`：`templates_list`、`templates_get`（只读） | `direct`：搜索并打开模板 | — | 同一模板列表、字段契约与站内链接 |
| `template.generate_candidate` | 模板 · 生成模板候选 | `read` | `unsupported`：只校验/导入现成包 | `direct`：候选 → 校验 → 预览，不保存 | `launch`：由 AI 模式/`assistant.conversation` 承载 | AI 候选不落库 | 候选不是已保存模板；未经审批零写入 |
| `template.save` | 模板 · 保存/更新模板 | `write` | `direct`：`template import [--update]` | `assistant-approval`：`templates_save` | `handoff`：通过画布或导入确认预览目标 | 保存确认在规范表面完成 | 同一 runtime store 与 revision 冲突语义；冲突保留候选 |
| `template.import_package` | 模板 · 导入模板包 | `write` | `direct`：`template import`、`template-package validate` | `unsupported`：附件解析走 `assistant.attachment`，候选预览走 `template.generate_candidate`/`preview.artifact`；不导入 | `handoff`：JSON → 校验 → 模板表面导入预览确认 | 模板表面已提供导入预览确认 UI | 同一 `parseUserTemplatePackage`；导入预览与保存确认在模板表面完成 |
| `template.export` | 模板 · 导出模板包 | `read` | `direct`：`template export` | `unsupported`：无导出工具 | `unsupported`：面板不导出 | CLI 导出模板包/版本 | 导出只读，不改变模板 |
| `template.edit_canvas` | 模板 · 画布编辑 | `write` | `unsupported`：无逐元素编辑 | `unsupported`：v1 不支持逐元素改写 | `handoff`：打开画布 | 画布编辑只保留规范界面 | 编辑器只保留一个规范界面 |
| `template.version_history` | 模板 · 版本历史/恢复 | `write` | `direct`：`template versions`、`template restore-version`、`template export --version` | `unsupported`：不管理版本 | `handoff`：打开 `/canvas?...&panel=versions` | 恢复版本写入；画布编辑另属 `template.edit_canvas` | 版本恢复经画布/CLI 校验与 revision 保护 |
| `template.lifecycle` | 模板 · 元数据/归档/删除 | `destructive` | `direct`：`template update`、`rename`、`archive`、`restore`、`delete` | `unsupported`：不在工具白名单 | `handoff`：打开模板归档管理 | 重命名/删除在模板页；CLI 显式命令直接执行 | 面板/助手不直接执行破坏性操作；Web 经页面确认；CLI 显式命令 |
| `batch.organize` | 数据与批量 · 批量数据整理 | `read` | `direct`：`batch-preview --csv` | `direct`：批量模式本地解析、映射并填表 | `handoff`：模板详情打开批量表 | 应用只填表；AI 批量整理走 `assistant.conversation` 启动 | 应用只填表，不打印、不写库；默认不触网 |
| `batch.preview_print` | 数据与批量 · 批量预览/批量打印 | `device` | `direct`：`batch-preview`、`print --artifacts` | `unsupported`：只支持单 artifact 打印 | `handoff`：模板详情打开批量表 | 批量打印逐行预览 | 批量打印必须逐行预览与定位错误 |
| `preview.artifact` | 预览与打印 · 预览/查看 artifact | `read` | `direct`：`preview`、`template-package preview`、`template-package packets` | `direct`：`templates_preview`；`artifacts_get` 仅 `browser-static` | `unsupported`：面板详情展示模板预览；artifact 查看在模板/画布页面 | — | 同一 artifact seam；预览失败不显示占位成功图 |
| `print.single_preview` | 预览与打印 · 打印单个预览 | `device` | `direct`：`print --artifact`、`print --template`、`print --safe-text`、`template-package print` | `assistant-approval`：`print_execute`，需已有 artifact + printer | `confirm`：当前预览 + 已选设备 → 内联确认 | 无预览不出现；有预览但未选设备/路径不可用则禁用并说明原因，提供打开设备抽屉或 `/system?panel=settings` 入口 | 不自动打印、不静默切换打印路径 |
| `device.list_probe` | 预览与打印 · 打印机列表/探测 | `device` | `direct`：`printers`、`probe` | `direct`：`printers_list`、`printers_probe`（只读，10 秒限流） | `direct`：刷新列表、探测当前设备 | 共享探测节流已提取 | 同一 10 秒节流与错误分类 |
| `device.select` | 预览与打印 · 选择当前设备/打开设备抽屉 | `read` | `unsupported`：命令用 `--printer` 指定 | `unsupported`：工具显式传 `printerId` | `direct`：打开设备抽屉/切换选择 | 纯 UI 上下文操作 | 仅面板 |
| `inventory.search` | 库存 · 搜索/查看物料 | `read` | `direct`：`inventory list`、`inventory show` | `direct`：`inventory_list`、`inventory_get` | `direct`：搜索并打开物料详情 | — | 同一物料记录、库存与链接 |
| `inventory.save_material` | 库存 · 新建/更新物料 | `write` | `direct`：`inventory create`、`inventory update` | `assistant-approval`：`inventory_save_material`、`inventory_import_materials`、`inventory_netlist_candidates` | `handoff`：新建/编辑表单 | 批量导入逐项审批，仅写 add 行 | 同一 schema；批量导入逐项审批 |
| `inventory.adjust` | 库存 · 库存调整/需求草稿 | `write` | `direct`：`inventory adjust` | `assistant-approval`：`inventory_import_materials`、`inventory_create_demand_draft`、`inventory_netlist_candidates`、`inventory_apply_adjustment` | `handoff`：物料详情库存调整卡 | actor 固定 | 冲突保留输入并提供重试 |
| `inventory.binding_print` | 库存 · 模板绑定/库存标签打印 | `write` | `direct`：`inventory create --bindings`、`inventory update --bindings`、`inventory print` | `unsupported`：不管理绑定；打印仅经 `print_execute` | `handoff`：物料详情绑定/打印卡 | 绑定写入与打印共用库存/打印 seam | 绑定与库存打印属于库存工作区，不复制到面板 |
| `inventory.archive` | 库存 · 归档/恢复/删除物料 | `destructive` | `direct`：`inventory archive`、`restore`、`delete` | `unsupported`：保存物料不归档/删除 | `handoff`：库存归档筛选 | 删除在详情页确认；CLI 显式命令直接执行 | 面板/助手不直接执行破坏性操作；Web 经页面确认；CLI 显式命令 |
| `inventory.agent_import` | 库存 · Agent 导入工作流 | `write` | `direct`：`agent-import catalog`、`inventory`、`create`、`open`、`wait`、`fulfill` | `unsupported`：无 agent-import 工具 | `unsupported`：面板 v1 不承载 | 草案经 agent 确认页写入 | 复用确认页与事务写入，不在面板复制 |
| `system.runtime_status` | 系统与数据 · 运行状态/打印路径状态 | `read` | `direct`：`printers`；无统一 status（诊断读取归 `system.diagnostics`） | `direct`：`runtime_status`（运行面、browser-direct、数据目录就绪；不含 provider 状态；palette AI 模式另行只读读取现有 assistant client） | `direct`：面板内只读状态摘要；设备抽屉/系统页另走动作 | service-api 状态由 UI/footer 展示；`dataDirectoryReady` 仅 `browser-static` 有意义 | 状态来自运行时能力，不在 UI 猜测 |
| `system.app_settings` | 系统与数据 · 应用设置（BBOX、默认打印参数） | `write` | `unsupported`：渲染参数随命令传入 | `unsupported`：不写设置 | `handoff`：`/system?panel=settings` | 设置写入进系统页 | 不在面板直接改 |
| `system.data_directory` | 系统与数据 · 数据目录/备份/恢复/整库 ZIP | `destructive` | `direct`：`config get-data-dir`、`set-data-dir` | `unsupported`：禁止数据目录/归档/备份工具 | `handoff`：`/system?panel=data-storage` | CLI 仅目录配置，无整库备份/恢复/导入导出 | 必须走已有确认、保护快照与写入租约 |
| `system.diagnostics` | 系统与数据 · 诊断导出/清理 | `destructive` | `direct`：`diagnostics summary`、`query`、`manifest`（只读已导出文件） | `unsupported`：无专用诊断工具；运行状态走 `system.runtime_status` | `handoff`：`/system?panel=diagnostics` | Web 导出/清理在系统页确认；CLI 只读 | 导出与清理走页面确认 |
| `system.ai_settings` | 系统与数据 · AI provider/用量/审计/清空历史 | `destructive` | `unsupported`：不适用 | `unsupported`：不写配置；运行状态走 `system.runtime_status`；用量/审计/清空在 `/system` | `handoff`：`/system?panel=assistant` | key 只在 IndexedDB；清空历史需页面二次确认 | 不在面板/助手直接改配置或清空 |
| `assistant.conversation` | 助手与文件 · 发起/继续 AI 对话 | `write` | `unsupported`：确定性表面，不内嵌聊天 | `direct`：新建/切换/删除会话；重命名尚未接入 | `launch`：新对话（prompt + 附件）→ 打开助手 | 打开助手为 `ui.navigation` direct | 只启动一个助手表面，不复制流式/审批 UI |
| `assistant.attachment` | 助手与文件 · 文件附件 | `read` | `unsupported`：CLI 用各命令的文件路径参数，不使用助手附件 | `direct`：文本/Markdown/JSON/表格/PDF/图片；本地解析；6 个/20 MB、PDF 40 页、表格展开后 8 MB（未压缩）、40,000/120,000 字符 | `launch`：随 `assistant.conversation` 启动交接；文件路由由共享路由器分派 | 共享粘贴入口与文件级错误 UI 已实现 | 无服务端上传；沿用 `assistant-browser/attachments` |
| `ui.navigation` | 导航 · 页面与助手入口 | `read` | `unsupported`：不适用 | `unsupported`：只读问答与站内链接，不控制 UI | `direct`：页面与打开助手 | — | 纯 UI 能力，仅面板 |
| `ui.search` | 搜索 · 页面/命令/模板/物料/最近模板 | `read` | `unsupported`：不适用 | `unsupported`：只读问答，不提供列表搜索 | `direct`：搜索并打开权威记录 | 不搜索 artifact/打印历史/助手历史对话 | 纯 UI 能力，仅面板 |

## 运行时可用性

| capability id | `browser-static` | `server-http` | `demo` | 说明 |
| --- | --- | --- | --- | --- |
| `template.search` | `available` | `available` | `simulated` | — |
| `template.generate_candidate` | `available` | `available` | `simulated` | AI 候选；demo 走 Mock |
| `template.save` | `available` | `available` | `simulated` | 规范表面保存 |
| `template.import_package` | `available` | `available` | `simulated` | handoff 到模板导入预览 |
| `template.export` | `unavailable` | `unavailable` | `unavailable` | CLI-only |
| `template.edit_canvas` | `available` | `available` | `simulated` | — |
| `template.version_history` | `available` | `available` | `simulated` | — |
| `template.lifecycle` | `available` | `available` | `simulated` | handoff 到 `/system?panel=archived-templates` |
| `batch.organize` | `available` | `available` | `simulated` | — |
| `batch.preview_print` | `available` | `available` | `simulated` | 批量打印逐行预览 |
| `preview.artifact` | `available` | `available` | `simulated` | — |
| `print.single_preview` | `available` | `available` | `simulated` | browser-static 需已连接浏览器打印机；server-http 走活动打印路径 |
| `device.list_probe` | `available` | `available` | `simulated` | 运行时设备不可用时禁用并说明原因 |
| `device.select` | `available` | `available` | `simulated` | — |
| `inventory.search` | `available` | `available` | `simulated` | — |
| `inventory.save_material` | `available` | `available` | `simulated` | — |
| `inventory.adjust` | `available` | `available` | `simulated` | — |
| `inventory.binding_print` | `available` | `available` | `simulated` | — |
| `inventory.archive` | `available` | `available` | `simulated` | — |
| `inventory.agent_import` | `unavailable` | `available` | `simulated` | server-http 确认页；browser-static 无 `/api/agent-import`；demo 模拟 |
| `system.runtime_status` | `available` | `available` | `simulated` | service-api 状态由 UI/footer 展示 |
| `system.app_settings` | `available` | `available` | `simulated` | handoff 到 `/system?panel=settings` |
| `system.data_directory` | `available` | `available` | `simulated` | handoff 到 `/system?panel=data-storage`；demo 不读写真实数据 |
| `system.diagnostics` | `available` | `available` | `simulated` | handoff 到 `/system?panel=diagnostics`；demo 不读写真实数据 |
| `system.ai_settings` | `available` | `available` | `simulated` | handoff 到 `/system?panel=assistant`；demo 不读写真实数据 |
| `assistant.conversation` | `available` | `available` | `simulated` | browser harness；demo 脚本化 Mock |
| `assistant.attachment` | `available` | `available` | `simulated` | 浏览器本地解析 |
| `ui.navigation` | `available` | `available` | `simulated` | — |
| `ui.search` | `available` | `available` | `simulated` | — |

## 表面不变量

- 同一能力在三端 MUST 使用同一稳定 `id`、`effect` 与 `runtimeAvailability`；每个表面 MUST 声明符合本矩阵的 `mode`（`direct | confirm | assistant-approval | handoff | launch | unsupported`），入口只改变交互方式。
- 能力矩阵的 palette `mode` 描述该能力在面板中的承载方式；顶级动作目录与 handoff 目录定义用户可见入口。`launch` 由 AI 模式/`assistant.conversation` 承载；`handoff` 必须对应 handoff 表目标或复用的目标。
- `system.runtime_status` 的 palette `direct` 只表示面板内只读状态摘要（运行面、打印路径、数据目录就绪），不产生独立顶级命令；摘要读取失败时按不可用原因处理，由 `VER-PALETTE-001`/`VER-PALETTE-007` 覆盖。
- CLI 与命令面板的确定性动作 MUST 复用同一 runtime store、校验与打印 seam；AI 助手工具 MUST 继续通过现有工具适配器访问同一数据层。
- 命令面板 `confirm` 在 v1 仅用于打印当前预览；其他写入 MUST 为 `handoff` 或由助手审批，不得在面板内直接执行。
- 命令面板/助手不直接执行破坏性操作；Web 规范页面经确认后执行；CLI 通过显式命令与基线直接执行。
- AI 助手审批 MUST 绑定输入摘要、目标（存储或打印路径）、会话与 10 分钟过期；业务修订号在可用时由目标操作校验；助手写工具白名单 MUST 保持为 `templates_save`、`inventory_save_material`、`inventory_import_materials`、`inventory_create_demand_draft`、`inventory_netlist_candidates`、`inventory_apply_adjustment`、`print_execute`。
- 设备探测 MUST 在助手工具与命令面板之间共享同一 10 秒节流。
- 命令面板 MUST NOT 通过 `handoff` 绕过目标表面的确认、revision 冲突、保护快照或权限守卫。
- MCP 与 HTTP agent 表面不在本矩阵内，其既有工具与命令契约不因本主题改变。
