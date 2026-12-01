# Office 文档写入与编辑方案（docx / xlsx）

| 项目 | 内容 |
| --- | --- |
| 状态 | 已实现并随 1.0.2 发布（2026-12-01 回填）；原文为 2026-11-29 提案：补全撤销工具、下载冲突策略、共享写权限与 denied/prompt 分流、宏格式口径、默认保存方式 |
| 目标版本 | v1.2（解析能力之后） |
| 影响范围 | 新增 `packages/office-writer`；`agent-core` 确认字段；Side Panel 写工具、下载、确认与撤销；i18n |
| 前置 | `packages/office-parser` 已实现并接入读工具（`read_office_outline` / `read_office_content`） |
| 不在本期 | `.doc` / `.xls` 写回与格式转换、图表/图片生成、模板套用、批注与修订、协作编辑 |

## 0. 结论

1. **读与写分成两个包**：`office-parser` 只读、`office-writer` 只写。写包复用解析包的 `detectFormat`、`OFFICE_SIZE_LIMITS`、`DEFAULT_OFFICE_LIMITS`，不重复定义上限。
2. **写只支持 `.docx` / `.xlsx`**；`.doc` / `.xls` 是二进制旧格式，只读、不写回、**不做转换另存**。需要现代格式时，由用户在 Word / WPS 里另存，产品不替用户转换（避免“看起来成功、格式全丢”的隐性降级）。
3. **两种写路径**：
   - **新建**：Markdown → docx、二维表 → xlsx，写到下载目录；
   - **原地编辑**：对已绑定文件做 OOXML 外科手术，只改 `word/document.xml` 或目标 sheet XML，其余 zip 条目按字节原样复制。图表、图片、透视表、宏、签名文件不会被重写。
4. **五个写操作工具**：`create_docx`、`create_xlsx`、`edit_docx`、`edit_xlsx`、`undo_document_edit`（P4 已落地）。编辑类工具覆盖用户的原文件时，确认条提供两个选择：**覆盖原文件** 或 **另存为新文件（下载）**，由用户当场决定；覆盖必须每次确认，不受“全局自动执行”开关影响。
5. **安全网**：写前校验文件未被外部修改；选择覆盖时把原始字节留在内存里做**一步撤销**；选择另存时原文件完全不动；写失败时 `createWritable` 不会留下半截文件；关闭侧边栏即失去撤销（文档内容不二次落盘）。
6. **能力边界（内容优先）**：保证文字、列表、表格、单元格值/公式正确；不新增样式、图片、图表。编辑时原文件的格式与对象保持不动，但新增段落使用默认样式。
7. 预计 **8–11 人日**（见 §16）。

---

## 1. 范围与原则

### 1.1 场景

- 「把这份季度报告整理成 Word 发我」→ 新建 `.docx`；
- 「把聊天里这个表导出成 Excel」→ 新建 `.xlsx`；
- 「在『合同.docx』第 3 条后面加一句违约条款」→ 原地编辑或另存新文件；
- 「把『销售.xlsx』里 3 月的数据改成最新一版」→ 原地编辑或另存新文件；

### 1.2 原则

1. **内容优先**：写入目标是内容正确、能打开、不损坏原文件；不追求版式还原（与解析方案 §1.4 一致）。
2. **最小改写**：编辑只改必须改的 XML part，其余压缩包条目按原始字节写回，避免“整包重写”带来的对象丢失。
3. **破坏性操作必须可见**：覆盖哪个文件、改了什么、能不能撤销，都要在确认条里说清楚。
4. **旧格式只读**：`.doc` / `.xls` 的写回需要二进制写入器，收益低、风险高；转换另存会让用户以为格式被保留，实际丢版式，因此也不做。需要现代格式时请用户在 Office / WPS 中另存。
5. **不做隐式转换**：模型不能把 `.docx` 的编辑悄悄变成“重新生成一份”，那会丢格式；产品也不提供 `.doc→.docx` 这类转换，需要时由用户在 Office / WPS 中另存。

### 1.3 与解析方案的关系

- 解析包提供 `detectFormat`、`OFFICE_SIZE_LIMITS`、`DEFAULT_OFFICE_LIMITS`、`OfficeParseError`；
- 编辑工具复用 `apps/chrome-extension/src/sidepanel/office-tools.ts` 里已导出的 `loadBoundOfficeFile(sessionId, fileName)`，它已经做了“取句柄 → getFile → 总上限 → detectFormat → 格式上限”的完整校验；
- 编辑成功后要让解析缓存失效（size/mtime 变了本来就会换 key，但仍加一个显式清理，见 §10）。

读侧现状（2026-11-29）：`packages/office-parser` 与 `read_office_outline` / `read_office_content` 已实现；但 `FilePreview` 的 Office 分支、`file.kind*` / `file.warning.*` 文案与 `SYSTEM_PROMPT` 的 Office 段落（解析方案 P3）尚未落地。写方案的预览刷新与撤销按钮依赖 P3；提示词只依赖工具本身，可以独立落地。

---

## 2. 现状与约束

| 位置 | 现状 |
| --- | --- |
| `packages/office-parser` | 已实现 docx/xlsx/doc/xls 解析、`detectFormat`、尺寸上限、`readSheetRange`；纯函数、可测试 |
| `apps/chrome-extension/src/sidepanel/office-tools.ts` | 已注册 `read_office_outline` / `read_office_content`；`loadBoundOfficeFile` 返回 `{ file, bytes, format }`，**不含 `handle`**，编辑工具需要补 |
| `apps/chrome-extension/src/sidepanel/file-tools.ts` | `write_file` 只写纯文本，已用 `handle.createWritable()`；但 `bindFile` 的 `showOpenFilePicker` 只授予读权限，这条授权链是断的（见 §10.6）。`download_file` 走 `chrome.downloads` + data URL；`resolveDownloadName` 只补 `.md`；`startDownload` 与 `onDeterminingFilename` 都硬编码 `conflictAction: 'overwrite'` |
| `apps/chrome-extension/src/sidepanel/office-cache.ts` | 解析缓存 key 为 `sessionId::name::size::lastModified`，文件一变自动换 key；没有显式清理入口 |
| `apps/chrome-extension/src/sidepanel/App.tsx` | 工具在 `provider.supportsToolCalls` 时注册；确认条显示工具名 + 原始参数 JSON；`skipConfirm` 会跳过所有确认 |
| `apps/chrome-extension/src/sidepanel/components/FilePreview.tsx` | 仍是纯文本预览；撤销按钮已落地，Office 结构/内容分支（解析方案 P3）未实现 |
| `apps/chrome-extension/src/shared/i18n.ts` | 尚无 `file.kind*`、`file.warning.*` 与 Office 预览用的 `file.previewOutline` / `file.previewContent` / `file.previewSheet`；通用的 `file.previewTitle` / `file.previewBinary` 等已存在 |
| `packages/agent-core` | `AgentTool` 有 `requiresConfirmation`；`ConfirmationRequest` 无摘要字段，无法针对文件覆盖做差异化确认 |

约束与写相关的新增点如下。`write_file` / `download_file` 仍只处理文本（`write_file` 的确认策略改为每次确认，见 §10.5），Office 写入走新的 `create_*` / `edit_*` 工具，避免把二进制塞进文本白名单：

| 约束 | 影响 |
| --- | --- |
| File System Access 写权限 | `write_file` / 编辑工具都走 `handle.createWritable()`；但 `showOpenFilePicker` 只授予读权限，`queryPermission({mode:'readwrite'})` 通常是 `'prompt'`，**不能预检**，必须由确认点击调用 `requestPermission`（见 §10.6），工具内只捕获 `NotAllowedError` 兜底；文件被 Word/WPS 占用时写入会失败，需要明确文案 |
| 无后端 | 生成与编辑都在 Side Panel 完成；不引入转换服务 |
| 下载目录 | 新建文件只能落到下载目录；想覆盖别的路径，必须先绑定该文件再走编辑 |
| 工具参数校验 | `JsonSchema` 支持对象/数组/字符串/数字/布尔/enum/范围/`minLength`/`maxLength`，但没有 `oneOf`；`create_xlsx` 的 `rows` 内层数组与 `edit_xlsx` 的 `cells` 值不做 schema 校验，执行时逐个校验 |
| 单次模型输出有限 | 一次调用生成整篇文档适合几页到十几页；超长文档分多次生成不在本期（§17） |
| 压缩包安全 | 编辑要解压整个包，必须沿用解析包的条目数/单条/总量/压缩比上限 |

---

## 3. 能力矩阵

| 操作 | docx | xlsx | doc | xls |
| --- | --- | --- | --- | --- |
| 读（已有） | ✅ | ✅ | ✅ | ✅ |
| 新建 | ✅ Markdown → docx | ✅ 多工作表 | ❌ | ❌ |
| 原地编辑（覆盖） | ✅ 文字/段落/表格单元格 | ✅ 单元格/追加行 | ❌ | ❌ |
| 编辑结果另存新文件 | ✅ | ✅ | ❌ | ❌ |
| 保留原有对象 | ✅ 图片/图表等原样复制 | ✅ 图表/图片/透视表原样复制 | — | — |
| 格式转换（doc→docx 等） | ❌ | ❌ | ❌ | ❌ |

新建只产出 `.docx` / `.xlsx`；`.docm` / `.xlsm` 仅支持原地编辑，且原样保留 `vbaProject.bin`（记 `macros-preserved`）。

---

## 4. 总体架构

```
       模型工具调用
            │
   ┌────────▼─────────────────────────────┐
   │ sidepanel/office-write-tools.ts      │  参数校验、确认摘要、错误映射
   └────────┬─────────────────────────────┘
            │
   ┌────────▼───────────────┐      ┌──────────────────────────┐
   │ office-writer（纯函数）│      │ sidepanel/office-edit-   │
   │  createDocx / editDocx │◄─────│ history.ts（内存撤销）    │
   │  createXlsx / editXlsx │      └──────────────────────────┘
   └────────┬───────────────┘
            │
   ┌────────▼───────────────┐      ┌──────────────────────────┐
   │ OOXML 包：fflate       │      │ office-parser            │
   │ XML：@xmldom/xmldom    │      │ detectFormat / limits    │
   │ docx 生成：docx 库     │      └──────────────────────────┘
   │ xlsx 生成：SheetJS     │
   └────────────────────────┘
            │
   ┌────────▼──────────────────────────────┐
   │ 落盘：chrome.downloads（新文件）       │
   │       handle.createWritable（覆盖原文件）│
   └───────────────────────────────────────┘
```

为什么“外科手术”而不是整包重写：

- SheetJS 的 `write` 会重写整个工作簿，社区版对图表、图片、透视表的支持不完整，用户的工作表可能被静默降级；
- 只替换目标 part，其余条目字节不变，能把“编辑一个单元格”造成的数据损失压到最小；
- docx 同理：图片、页眉页脚、主题、嵌入对象全部原样保留，只动 `document.xml`。

代价是我们要自己处理 XML 序列化与 zip 重组，见 §7、§9 与 §17 的风险项。

依赖声明：`packages/office-writer` 需要自己声明 `docx`、`@xmldom/xmldom`、`fflate`、`xlsx` 与 `office-parser: workspace:*`。`xlsx` 必须与 `office-parser` 使用完全相同的 CDN tarball URL 与版本，否则 pnpm 会装出两份 SheetJS。解包/打包逻辑在 writer 内实现（`office-parser/src/zip.ts` 未导出），上限常量仍从 parser 导入。

---

## 5. 工具设计

四个写操作工具（P4 再加 `undo_document_edit`）放在新文件 `apps/chrome-extension/src/sidepanel/office-write-tools.ts`，导出 `createOfficeWriteTools(sessionId)`，在 `App.tsx` 与现有 `createOfficeTools` 一起注册。

### 5.1 `create_docx`

```ts
{
  name: 'create_docx',
  description:
    'Create a new Word document (.docx) from markdown and save it to the Downloads folder. ' +
    'Supports headings (#..######), paragraphs, bullet/ordered lists, GFM tables, fenced code blocks, ' +
    'and **bold** / *italic* / `code` inline. Existing files are kept unless overwrite is true. ' +
    'This is a side-effecting action that requires user confirmation.',
  parameters: {
    type: 'object',
    properties: {
      file_name: { type: 'string', description: 'File name ending in .docx; may include a subdirectory' },
      markdown: { type: 'string', maxLength: 300_000 },
      title: { type: 'string', description: 'Document title shown in Word properties' },
      overwrite: { type: 'boolean', description: 'Replace an existing file with the same name (default false)' },
    },
    required: ['file_name', 'markdown'],
    additionalProperties: false,
  },
  requiresConfirmation: true,
}
```

返回：

```json
{
  "ok": true,
  "data": { "file": "季度报告.docx", "downloadId": 123, "bytes": 18234, "characters": 4200 },
  "message": "已生成《季度报告.docx》（18 KB），保存在下载目录"
}
```

### 5.2 `create_xlsx`

```ts
{
  name: 'create_xlsx',
  description:
    'Create a new Excel workbook (.xlsx) from sheet definitions and save it to Downloads. ' +
    'Each sheet has a name and rows of values (string, number, boolean, null); a string starting with "=" ' +
    'becomes a formula. Existing files are kept unless overwrite is true. ' +
    'This is a side-effecting action that requires user confirmation.',
  parameters: {
    type: 'object',
    properties: {
      file_name: { type: 'string' },
      sheets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            rows: { type: 'array', items: { type: 'array' } },
          },
          required: ['name', 'rows'],
          additionalProperties: false,
        },
      },
      overwrite: { type: 'boolean' },
    },
    required: ['file_name', 'sheets'],
    additionalProperties: false,
  },
  requiresConfirmation: true,
}
```

`rows` 的内层数组不做 schema 校验（`JsonSchema` 不支持联合类型），执行时逐个校验值类型。

### 5.3 `edit_docx`

```ts
{
  name: 'edit_docx',
  description:
    'Edit a bound .docx. operations is a list; each has op plus its own fields: ' +
    'replace_text (find, replace, all, mode: "single_run"|"paragraph"), append_paragraph (text), ' +
    'insert_paragraph_after (anchor, text), delete_paragraph (anchor, all), ' +
    'set_table_cell (table, row, column, text; table/row/column are 1-based). ' +
    'Returns applied counts and warnings. When confirming, the user chooses to overwrite the bound file ' +
    'or save the result as a new download; one-step undo applies to overwrite. Charts, images and other ' +
    'parts are preserved.',
  parameters: {
    type: 'object',
    properties: {
      file_name: { type: 'string' },
      operations: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            op: {
              type: 'string',
              enum: [
                'replace_text',
                'append_paragraph',
                'insert_paragraph_after',
                'delete_paragraph',
                'set_table_cell',
              ],
            },
            find: { type: 'string' },
            replace: { type: 'string' },
            text: { type: 'string' },
            anchor: { type: 'string' },
            all: { type: 'boolean' },
            mode: { type: 'string', enum: ['single_run', 'paragraph'] },
            table: { type: 'integer', minimum: 1 },
            row: { type: 'integer', minimum: 1 },
            column: { type: 'integer', minimum: 1 },
          },
          required: ['op'],
          additionalProperties: false,
        },
      },
    },
    required: ['file_name', 'operations'],
    additionalProperties: false,
  },
  requiresConfirmation: true,
  alwaysConfirm: true,
  confirmationChoices: ['save_as', 'overwrite'],
}
```

`confirmationChoices` 是新增的 `AgentTool` 字段：确认条据此渲染“另存为新文件 / 覆盖原文件”两个按钮，用户的选择通过 `context.confirmationChoice` 传回 `execute`（`'save_as' | 'overwrite'`）。**未收到选择时按 `'save_as'` 处理**：默认路径必须是非破坏性的，只有用户显式点“覆盖原文件”才写回原文件。

返回：

```json
{
  "ok": true,
  "data": {
    "file": "季度报告.docx",
    "applied": 3,
    "replacements": 2,
    "savedAs": "overwrite",
    "warnings": ["formatting-collapsed"],
    "undo": true
  },
  "message": "已修改《季度报告.docx》（覆盖）：替换 2 处、追加 1 段；原文可在本会话内撤销"
}
```

### 5.4 `edit_xlsx`

```ts
{
  name: 'edit_xlsx',
  description:
    'Edit a bound .xlsx: set cell values by A1 reference (cells is an object like {"B2": 100}) ' +
    'and/or append rows to a sheet. Strings starting with "=" become formulas. Charts, images and other ' +
    'parts are preserved. When confirming, the user chooses to overwrite the bound file or save the ' +
    'result as a new download; one-step undo applies to overwrite.',
  parameters: {
    type: 'object',
    properties: {
      file_name: { type: 'string' },
      sheet: { type: 'string', description: 'Target sheet name; required when cells or append_rows are given' },
      cells: { type: 'object', description: 'Map of A1 reference to value (string, number, boolean, null)' },
      append_rows: { type: 'array', items: { type: 'array' } },
    },
    required: ['file_name'],
    additionalProperties: false,
  },
  requiresConfirmation: true,
  alwaysConfirm: true,
  confirmationChoices: ['save_as', 'overwrite'],
}
```

返回：

```json
{
  "ok": true,
  "data": {
    "file": "销售明细.xlsx",
    "sheet": "明细",
    "cells": 12,
    "range": "B2:H13",
    "appendedRows": 0,
    "recalculated": true,
    "savedAs": "overwrite",
    "warnings": [],
    "undo": true
  },
  "message": "已更新「明细」12 个单元格（B2:H13），覆盖原文件；保存后 Excel 会重算公式"
}
```

与 `edit_docx` 一致：`savedAs` 为 `'save_as'` 时，`file` 是下载后的新文件名，`message` 用“已另存为…”，不出现“覆盖”。`savedAs` 枚举统一为 `'save_as' | 'overwrite'`，与 `confirmationChoice` 用同一套词汇。

### 5.5 撤销工具（P4）

```ts
{
  name: 'undo_document_edit',
  description:
    'Restore the previous content of a bound file overwritten in this session. Only the last overwrite ' +
    'can be undone; save-as results do not create an undo record. The restore is itself an overwrite, ' +
    'so it also requires confirmation and is only kept in memory while the side panel stays open.',
  parameters: {
    type: 'object',
    properties: {
      file_name: { type: 'string', description: 'Bound file name' },
    },
    required: ['file_name'],
    additionalProperties: false,
  },
  requiresConfirmation: true,
  alwaysConfirm: true,
}
```

模型在用户说“撤销/改回去”时调用；UI 同时提供按钮，两条路共用 `office-edit-history.ts`。只有“覆盖原文件”的编辑才有快照；“另存为新文件”不会改动原文件，也就没有可撤销的内容。

### 5.6 确认摘要与保存方式

`agent-core` 做几处字段改动，让确认条能承载“覆盖 / 另存”选择与写权限申请：

```ts
// types.ts
export type ConfirmationResult = boolean | { allowed: boolean; choice?: string }

export interface AgentTool {
  // ...
  /** true 或返回 true 时，忽略“全局自动执行风险操作”开关，始终弹出确认 */
  alwaysConfirm?: boolean | ((args: Record<string, unknown>) => boolean)
  /** 可选保存方式 id；宿主渲染成按钮，选择结果通过 context.confirmationChoice 传入 */
  confirmationChoices?: readonly string[]
  /** 写文件前需要先拿到 readwrite 权限（write_file / edit_* / undo_*） */
  requiresFileWritePermission?: boolean
}

export interface ConfirmationRequest {
  // ...
  forceConfirm?: boolean
  choices?: readonly string[]
  requiresFileWritePermission?: boolean
}

export interface AgentToolContext {
  // ...
  /** 用户在确认条选择的保存方式，例如 'overwrite' | 'save_as' */
  confirmationChoice?: string
}
```

Loop 把 `onConfirmationRequest` 的返回值归一化：`boolean` 视为 `{ allowed }`，对象里的 `choice` 原样透传到 `execute` 的 context；没选时由工具按 `save_as` 处理。Loop 同时把 `requiresFileWritePermission` 透传给确认请求，App 在 resolve 之前据此调用 `requestWritePermission`（§10.6）。

`forceConfirm` 必须由 loop 写入 `ConfirmationRequest`，宿主在 `skipConfirm` 开启时仍要检查 `request.forceConfirm`——否则“全局自动执行风险操作”会绕过文档覆盖确认。这个判断放在宿主的确认回调里，不能只放在 UI 按钮的显示逻辑里。

App 用工具名 + 参数生成本地化摘要，例如：

| 工具 | 摘要 |
| --- | --- |
| `edit_docx` | `「合同.docx」：3 个操作（替换 2 处、追加 1 段）——请选择保存方式` |
| `edit_xlsx` | `「销售.xlsx」：更新 12 个单元格（明细!B2:H13）——请选择保存方式` |
| `create_docx` | `将生成「季度报告.docx」（约 18 KB）到下载目录` |
| `create_docx` + `overwrite` | `将覆盖下载目录中的「季度报告.docx」` |

确认条按钮：

- `edit_docx` / `edit_xlsx`：`取消` / `另存为新文件`（primary，默认焦点）/ `覆盖原文件`（danger，二次说明“原文件将被替换”）；
- `write_file`：`取消` / `允许并授权写入`（点击后可能再弹一次浏览器写入授权）；
- 其他工具：`取消` / `允许`。

摘要用 i18n 键拼装，不要用工具返回的中文 `message`；原始参数 JSON 折叠在「详情」里。`alwaysConfirm` 为 true 时，即使用户打开“全局自动执行风险操作”，也必须弹确认。

### 5.7 错误码映射

沿用现有 `ToolErrorCode`，不新增：

| 场景 | code | message 要点 |
| --- | --- | --- |
| 未绑定 / 句柄失效 | `invalid_args` / `execution_failed` | 与读工具一致 |
| 参数缺字段、A1 非法、sheet 不存在 | `invalid_args` | 指出具体字段与可用 sheet |
| 旧格式（doc/xls）或加密 | `unsupported_page` / `execution_failed` | 说明只读，请用户在 Word / WPS 中另存为现代格式（产品不做转换） |
| 锚点找不到、find 未命中 | `invalid_args` | 提示先读原文确认文字 |
| 跨 run 匹配失败 | `invalid_args` | 建议 `mode: "paragraph"`（并说明会合并格式） |
| 合并单元格 / 共享公式 | `invalid_args` | 指向可写的左上角单元格 |
| 文件被占用（`NoModificationAllowedError`） | `execution_failed` | 提示关闭 Word/WPS 后重试 |
| `createWritable` 时权限已失效（`NotAllowedError` 兜底） | `execution_failed` | 提示重新授权，不要说“重新绑定” |
| 文件已被外部修改 | `execution_failed` | 提示重新读取后再改 |
| 超出上限 | `execution_failed` | 给出实际值与上限 |

`prompt` / `denied` / `missing` 是确认阶段的状态，由 App 在 resolve 前处理（见 §10.6），不会以工具结果出现；工具只捕获执行期才发现的 `NotAllowedError`。

---

## 6. docx 生成（Markdown → docx）

### 6.1 选型：直接用 `docx` 库

| 项 | 数据 |
| --- | --- |
| 版本 | `docx@9.16.2`（MIT、ESM、浏览器可用） |
| 体积 | `dist/index.mjs` 1.03MB；`esbuild --minify` 后 298KB；gzip **89KB**（整库、未 tree-shake） |
| 实际增量 | 按 `create_docx` 用到的 import 集 tree-shake，预计 **60–80KB gzip**；`await import('docx')` 切成独立 chunk，首屏 0 |
| 读取 | **不支持**：`docx` 只负责生成，没有解析 API；读取继续走 `office-parser` |

结论：上库。它替我们处理 `styles.xml`、`numbering.xml`、`sectPr`、表格与编号，省掉 600–800 行手写 OOXML，也避开了“Word 修复”这类兼容性风险；用 89KB 的懒加载 chunk 换这些是划算的。

### 6.2 Markdown → docx API 映射

| Markdown | docx API |
| --- | --- |
| `#`–`######` | `Paragraph({ heading: HeadingLevel.HEADING_1..6, children })` |
| 段落 | `Paragraph({ children: [TextRun...] })` |
| `-` / `*` / `+` | `Paragraph({ bullet: { level }, children })` |
| `1.` | `Document({ numbering: { config } })` + `Paragraph({ numbering: { reference, level } })` |
| 管道表格 | `Table` / `TableRow` / `TableCell`，表头行 `TextRun({ bold: true })`，宽度 100% |
| ``` 围栏 | 逐行 `TextRun({ font: 'Consolas' })` + `break`，保留空格 |
| `**x**` / `*x*` / `` `x` `` | `TextRun({ bold })` / `{ italics }` / `{ font: 'Consolas' }` |
| `[text](url)` | 只保留 `text`（超链接后续） |
| `>` 引用 | 后续 |

### 6.3 生成流程

```ts
const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType } =
  await import('docx')

const doc = new Document({
  creator: 'Web Chat Helper',
  title,
  styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
  numbering: { config: [/* bullet 与 decimal 各一份 */] },
  sections: [{
    properties: {
      page: {
        size: { width: 11906, height: 16838 },      // A4，单位 twip
        margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
      },
    },
    children: blocks,                                  // Paragraph | Table
  }],
})

const buffer = await Packer.toArrayBuffer(doc)           // 浏览器可用，不需要 Node Buffer
const bytes = new Uint8Array(buffer)
```

要点：

- `Packer.toArrayBuffer` 在扩展页可用；不要用 `Packer.toBuffer`（Node API）。
- 有序列表的 `numbering.config` 每份文档只建一次，多个列表共用 reference，Word 会自动续编号；需要“每个列表重新从 1 开始”时给每个列表单独 reference。
- 表格宽度用 `WidthType.PERCENTAGE, 100`，列宽按内容均分；不做合并单元格。
- 代码块用等宽字体与浅灰底色；不生成语法高亮。
- 中文默认字体：`TextRun({ font: { ascii: 'Calibri', eastAsia: '宋体' } })`，避免中文回退到默认西文字体。

### 6.4 Markdown 子集

| 语法 | 处理 |
| --- | --- |
| `#`–`######` | Heading1–6；`#` 后必须有空格 |
| 段落 | 空行分隔；连续行合并为一段（软换行） |
| `-` / `*` / `+` | 无序列表，缩进 ≥ 2 空格为下一级 |
| `1.` | 有序列表 |
| 管道表格 | 第一行为表头；分隔行 `---` 必需；单元格内 `\|` 转义 |
| ``` 围栏 | 代码块，等宽字体，保留换行与空格 |
| `**x**` / `*x*` / `` `x` `` | 粗体 / 斜体 / 行内代码 |
| `[text](url)` | 只保留 `text`（超链接后续） |
| `>` 引用 | 后续 |

空文档生成一个空段落。超过 `MAX_MARKDOWN_CHARS`（30 万字符）直接拒绝，不做静默截断。

### 6.5 为什么不复用 UI 的 Markdown 解析器

`apps/chrome-extension/src/ui/markdown-parse.ts` 面向 React 渲染，输出的是块结构 + 内联片段，且带 UI 层假设；写包要保持纯函数、可在 Node 测试，所以单独实现一个约 200 行的子集解析器，二者不共享。

### 6.6 验收

生成的 docx 必须：

1. 被 `office-parser` 反向解析后，文字与表格内容与输入一致（回归测试的硬指标）；
2. 在 Microsoft Word、WPS Office、LibreOffice 打开无“修复”提示，标题/列表/表格显示正常；
3. 体积合理（10 万字 Markdown 生成 < 2MB）。

---

## 7. docx 编辑（OOXML 手术）

### 7.1 管线

1. `fflate.unzipSync` 读出全部条目（先做条目数/大小/压缩比校验，复用解析包的上限值）；
2. `TextDecoder` 解 `word/document.xml`；
3. `@xmldom/xmldom` 的 `DOMParser` 解析成 DOM；带 errorHandler，解析出错直接失败，不拿半截 DOM 继续改；
4. 按操作修改 DOM；
5. `XMLSerializer` 序列化回字符串，`TextEncoder` 编码；序列化后补回 Word 期望的声明 `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`；
6. 用新条目替换旧条目，其余条目原样写回 zip。

`word/document.xml` 以外的任何条目都不解析、不重写。

### 7.2 操作语义

| 操作 | 行为 | 说明 |
| --- | --- | --- |
| `replace_text` | 在段落文字里查找并替换；`all` 控制全部/首个；`mode` 控制单 run / 整段 | 默认 `single_run`，保格式 |
| `append_paragraph` | 在 `w:body` 末尾（`sectPr` 之前）插入一个段落 | `\n` 变成 `w:br` |
| `insert_paragraph_after` | 找到第一个包含 `anchor` 的段落，在其后插入 | anchor 区分大小写 |
| `delete_paragraph` | 删除第一个包含 `anchor` 的 `w:body` 直属段落；`all` 删除全部 | 表格内段落不匹配，用 `set_table_cell` |
| `set_table_cell` | 第 `table` 个表格（文档顺序，1 起）的第 `row` 行、`column` 列 | 清空单元格内容后写入单段 |

`delete_paragraph` 与 `insert_paragraph_after` 只处理 `w:body` 直属段落：表格单元格里的段落删掉会留下没有 `w:p` 的 `w:tc`，Word 会判为损坏；单元格内容统一走 `set_table_cell`。段落内含书签、批注范围、域、图片时，`delete_paragraph` 直接拒绝（`unsupported_paragraph`），避免留下悬空引用。

限制：单次调用最多 50 个操作、替换文本 ≤ 10k 字符、`find` 非空。

### 7.3 跨 run 与格式

Word 常把一句话拆成多个 `w:r`（拼写检查、格式变化、修订）。处理策略：

- `single_run`：只替换落在**单个 `w:t`** 内的匹配。命中率最高、绝不破坏格式；如果段落整体能匹配但没有任何单个 `w:t` 命中，返回 `invalid_args`，提示改用 `paragraph` 模式。
- `paragraph`：把整段文字替换为目标值，保留第一个 run 的 `w:rPr`，清空其余 run 的文本，并记 `formatting-collapsed` 告警。段落里含图片、域代码、脚注引用时拒绝该段（`unsupported_paragraph`），避免把对象清掉。段落里含超链接时，合并后链接会消失，同样记 `formatting-collapsed`。
- 不做跨段落匹配；锚点/查找都按段处理。

### 7.4 保真与告警

- 未修改的 `document.xml` 内容在 DOM 往返中可能发生属性顺序、命名空间声明位置变化，但元素与属性值不变；P0 必须拿真实文档做“解析 → 序列化 → Word 打开”验证。
- 文档含 `_xmlsignatures/` 时记 `signature-invalidated`（签名在编辑后失效）。
- `.docm` 允许编辑但保留 `vbaProject.bin`，记 `macros-preserved`。
- 段落含批注范围/书签时照常编辑，记 `comments-may-shift`。
- 如果文档有修订（`w:ins`/`w:del`），只处理可见的 `w:t`；不合并修订。

### 7.5 不做的事

- 不新增/删除表格行列、不合并单元格、不设置字体字号；
- 不编辑页眉页脚、脚注、批注、文本框；
- 不处理内容控件（`w:sdt`）内部结构，只当普通文字段落；
- 不做“重排整篇”的 rewrite（后续可加，届时明确告知丢格式）。

---

## 8. xlsx 生成（SheetJS）

用 SheetJS 直接生成新工作簿：

```ts
const wb = XLSX.utils.book_new()
for (const sheet of sheets) {
  const ws: XLSX.WorkSheet = {}
  // 逐个单元格写入，才能区分字符串/数字/布尔/公式
  ws[addr] = formula ? { t: 'n', f: value.slice(1) }
    : typeof value === 'number' ? { t: 'n', v: value }
    : typeof value === 'boolean' ? { t: 'b', v: value }
    : { t: 's', v: value }
  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxRow, c: maxCol } })
  ws['!cols'] = widths
  XLSX.utils.book_append_sheet(wb, ws, sheet.name)
}
const bytes = new Uint8Array(
  XLSX.write(wb, { type: 'array', bookType: 'xlsx', compression: true }),
)
```

规则：

- 工作表名：去 `[]:*?/\`、截到 31 字符、去重（重名加 ` (2)`），改名时记 `sheet-renamed`；
- 列宽按每列最长显示宽度估算，夹在 8–50；
- 字符串单元格上限 32,767 字符（Excel 限制），超出报错；
- `=` 开头视为公式；公式正文去掉前导 `=`；空公式报错；
- 日期/时间不特殊处理，按字符串写入（后续再支持日期格式）；数字要参与计算就传 number；
- 不写样式（粗体表头、边框、冻结窗格暂不做）；
- 单工作簿上限：20 个 sheet、10 万个单元格、单表 5 万行、200 列；生成文件 ≤ 20MB。

`xlsx` 必须在 `createXlsx` 内部 `await import('xlsx')`，不能顶层静态 import：`office-write-tools.ts` 会被 `App.tsx` 静态引入，顶层 import 会把约 500KB 的 SheetJS 拉进首屏。构建验收要检查主 chunk 不含 xlsx（与解析包一致）。

---

## 9. xlsx 编辑（外科手术）

### 9.1 定位

1. 解包，读 `xl/workbook.xml` 与 `xl/_rels/workbook.xml.rels`；
2. 按 `sheet/@name` 找到 `r:id`，再按 rels 的 `Target` 解析出 `xl/worksheets/sheetN.xml`；
3. 读目标 sheet XML，`DOMParser`（带 errorHandler）解析；解析失败按 `invalid_file` 处理，不写回。

### 9.2 单元格写入

| 值 | XML |
| --- | --- |
| 字符串 | `<c r="B2" t="inlineStr"><is><t xml:space="preserve">华东</t></is></c>` |
| 数字 | `<c r="C2"><v>1200</v></c>` |
| 布尔 | `<c r="D2" t="b"><v>1</v></c>` |
| 公式 | `<c r="E2"><f>B2*C2</f></c>`（不写缓存值，交给 Excel 重算） |
| 空（`null`） | 删除该 `<c>`；空字符串保留单元格，写空 `<t></t>` |

要点：

- **字符串用 inlineStr，不碰 `sharedStrings.xml`**：既避免重排共享字符串表，也不会影响其他单元格的 `t="s"` 索引；
- 字符串前后有空格时加 `xml:space="preserve"`，否则 Excel 会吞掉空格；
- 保留原单元格的 `s`（样式索引），只改值与类型；
- **类型切换要清干净**：写新值前先删除旧的 `<v>`、`<is>`、`<f>`。数字删 `t` 后写 `<v>`；布尔设 `t="b"` 后写 `<v>1|0</v>`；公式删 `t`（字符串结果除外）、不写 `<v>`，只写 `<f>`；字符串设 `t="inlineStr"` 后写 `<is><t>`；空值删除整个 `<c>`。否则会留下 `t="s"` 却指向 `<v>` 的坏单元格，Excel 打开会报修复；
- 新单元格按列序插入 `<row>`，缺 `<row>` 时按行序创建；
- 单元格引用统一转大写（`b2` → `B2`），非法引用直接报错；
- 更新 `<dimension ref>` 的左上与右下（新单元格在更左上时也要扩展，只扩不缩）；
- 目标落在合并区域且不是左上角 → `invalid_args`，提示左上角；
- 目标是共享公式（`<f t="shared">`）→ 拒绝，提示只改普通单元格。

### 9.3 追加行

- 找到该 sheet 的最后一行（`<row r>` 最大值），从下一行开始写；
- 每行按列顺序创建单元格；空值跳过；
- 同步扩展 `dimension`。

### 9.4 公式重算

改了任何单元格都可能影响公式缓存：

1. `xl/workbook.xml` 的 `<calcPr>` 加 `fullCalcOnLoad="1"`（没有就创建）；
2. 删除 `xl/calcChain.xml`，同时删掉 `[Content_Types].xml` 里对应 `<Override>` 与 `xl/_rels/workbook.xml.rels` 里对应 `<Relationship>`；
3. 返回 `recalculated: true`，`message` 提示 Excel 打开时会重算。

### 9.5 保真

除目标 sheet XML、`xl/workbook.xml`（calcPr）、`[Content_Types].xml` 与 workbook rels（仅 calcChain 相关）外，其余条目按原始字节写回。因此：

- 图表、图片、形状、透视表、切片器不动；
- 条件格式、数据验证、表格对象、定义名称、外部链接不动；
- VBA（`.xlsm`）不动，记 `macros-preserved`；
- 不重算样式与共享字符串。

### 9.6 限制

- 只支持“改值/追加行”，不支持插列、删行、加 sheet、改格式（后续）；
- 单元格值上限 32,767 字符；
- 单个调用最多 1,000 个单元格、5,000 行追加；
- 文件上限沿用解析包：xlsx 10MB。

---

## 10. 落盘、确认与撤销

### 10.1 新建文件（下载目录）

- `resolveDownloadName` 增加第三个参数 `defaultExtension`（默认 `.md`），写工具传 `.docx` / `.xlsx`；扩展名必须严格等于 `.docx` / `.xlsx`：`.doc`/`.xls` 直接拒绝并提示改用现代格式，其他扩展名（如 `.txt`）也报 `invalid_args`，不做静默改写；
- `download_file` 继续传 `conflictAction: 'overwrite'`，保持现有文本下载行为；只有 `create_*` 与“另存”路径按 `overwrite` 参数或 `uniquify` 处理；
- `overwrite: false`（默认）时用 `conflictAction: 'uniquify'`，同名文件变成 `报告 (1).docx`，不覆盖任何已有文件；`overwrite: true` 才用 `'overwrite'` 并升级为强制确认；
- `conflictAction` 必须**两处同时生效**：`chrome.downloads.download` 的参数，以及 `onDeterminingFilename` 里 `suggest({ filename, conflictAction })` 的提示；`pendingDownloads` 条目增加 `conflictAction` 字段随下载传递。现有实现两处都硬编码 `overwrite`，直接沿用会覆盖同名文件；
- `file-tools.ts` 里新增 `downloadBytes(name, bytes, mime)`：`Blob` + `URL.createObjectURL` + `chrome.downloads.download`，在 `onChanged` 进入 `complete`/`interrupted` 后 `revokeObjectURL`；blob 失败且 ≤ 8MB 时退回 data URL；
- 复用现有 `pendingDownloads` / `onDeterminingFilename` 机制保住文件名；
- 下载完成后 `chrome.downloads.search` 取实际文件名，写入 `appendSessionArtifact`，与文本下载行为一致；
- `mimeForDownload` 增加 `.docx` / `.xlsx` 两个 MIME。

### 10.2 覆盖已绑定文件（原地编辑）

1. `loadBoundOfficeFile` 已经返回 `{ file, bytes, format }`；`LoadedOfficeFile` 增加 `handle` 字段，编辑工具直接用；
2. **写权限**：不要预检 `queryPermission({mode:'readwrite'})`——绑定后该状态通常是 `'prompt'`，预检会让覆盖永远失败，而重新绑定也不会授予写权限。由确认条“覆盖原文件”的点击触发共享的 `requestWritePermission(sessionId, file_name)`（见 §10.6）：先用**同步**的 `getLiveFileHandle` 取句柄，命中就立刻 `requestPermission({ mode: 'readwrite' })`，前面不要插入其他 await；未命中（浏览器重启后）允许一次 IndexedDB 读取再请求，仍落在 5 秒激活窗口内；若浏览器因激活失效拒绝，则让用户再点一次“授权写入”。只有 `granted` 才 resolve 确认；拒绝则取消，不写文件。工具内再 `createWritable()`，捕获 `NotAllowedError` 作为兜底（提示重新授权，不要提示重新绑定）；
3. 在内存里生成新字节；
4. **写前校验**：再次 `handle.getFile()`，比较 `lastModified` 与 `size`；与读取时不一致就中止，提示“文件已被其他程序修改，请重新读取”；
5. `createWritable()` → `write(bytes)` → `close()`；失败按错误类型映射（占用/权限/磁盘）；
6. 成功后 `updateFileMeta(sessionId, name, size, mtime)`，让 chip 与预览显示新大小；
7. 清理解析缓存里该文件的条目。

### 10.3 另存为新文件（编辑结果）

用户选择 `save_as` 时，不碰原文件：

1. 新文件名由原名派生：`季度报告（修改版）.docx`，经 `resolveDownloadName` 清洗；同名冲突用 `uniquify`；
2. 走 §10.1 的 `downloadBytes`，MIME 按扩展名；
3. 登记 artifact，返回 `savedAs: 'save_as'`；
4. 不记录撤销快照，原文件保持不动；也不调用 `updateFileMeta`；
5. 新文件仍只在下载目录，不在会话绑定里；要继续编辑，需要用户先绑定它（提示里说明）。

### 10.4 一步撤销

`apps/chrome-extension/src/sidepanel/office-edit-history.ts`：

```ts
interface EditSnapshot {
  sessionId: string
  name: string
  before: Uint8Array
  beforeSize: number
  /** 覆盖成功后的文件状态，撤销前用来确认文件没被外部改过 */
  writtenSize: number
  writtenLastModified: number
  at: number
}
```

- 只有“覆盖原文件”的编辑才记录快照；按 `sessionId::name` 覆盖式保存（每个文件只留最近一次）；单条 ≤ 25MB、总量 ≤ 60MB、最多 5 个文件，超限淘汰最旧；
- 覆盖成功后重新 `handle.getFile()`，把 `size` / `lastModified` 写入 `writtenSize` / `writtenLastModified`；
- `undo` 工具/按钮写回 `before` 前，先比较当前文件的 `size` / `lastModified` 与 `written*`：不一致说明文件被外部改过，拒绝撤销并提示重新读取；
- 撤销也是覆盖：它的确认点击同样走 `requestWritePermission`（`requiresFileWritePermission: true`）；
- 撤销成功后同样 `updateFileMeta` 并清理解析缓存，否则 chip 与预览仍显示覆盖后的大小；
- 撤销后清空该条记录；
- 内存 only，不写 IndexedDB；关闭侧边栏即丢失，文案里说明。

### 10.5 确认策略

- `edit_docx` / `edit_xlsx`：`alwaysConfirm: true` + `confirmationChoices: ['save_as', 'overwrite']` + `requiresFileWritePermission: true`，即使用户开启“全局自动执行风险操作”也必须弹出选择；未收到 `choice` 时按 `save_as` 处理；选 `save_as` 时不申请写权限；
- `undo_document_edit`：`alwaysConfirm: true` + `requiresFileWritePermission: true`（撤销即覆盖）；
- `write_file`：`alwaysConfirm: true` + `requiresFileWritePermission: true`。文本写入从“可自动执行”变成“每次确认”，这是修复授权链的代价；没有点击就拿不到写权限；
- `create_*`：普通确认；`overwrite: true` 时通过 `alwaysConfirm(args)` 升级为强制确认；走下载，不需要文件写权限；
- 确认条展示本地化摘要 + 折叠的原始参数；
- 用户拒绝或取消选择后由 loop 记入已执行签名，模型不能反复尝试同一调用。

### 10.6 共享写权限（write_file / edit_* / undo）

`write_file` 与编辑工具面临同一个缺口：`bindFile` 的 `showOpenFilePicker` 只授予读权限，直接 `createWritable()` 在权限状态为 `'prompt'` 时会抛 `NotAllowedError`。所以把“点击 → 申请写权限 → 再执行”做成共享能力，而不是只修 Office：

- `file-handle-store.ts` 新增：
  - `getLiveFileHandle(sessionId, name): FileSystemFileHandle | null`：同步读内存里的活句柄；
  - `requestWritePermission(sessionId, name): Promise<'granted' | 'denied' | 'prompt' | 'missing'>`：
    - 有活句柄时**同步**发起 `requestPermission({mode:'readwrite'})`；
    - 没有时用 `getFileHandle` 做一次 IDB 读取——它会把反序列化句柄写回 `liveHandles`，**不要另写一条不缓存的读取**；写权限绑在句柄实例上，工具随后必须拿到同一个实例（`getFileHandle` 优先返回 `liveHandles`）；
    - `requestPermission` 抛 `SecurityError`（激活失效）按 `'prompt'` 返回，用户再点一次即可；返回 `'denied'` 则重复点击不会恢复。
- `AgentTool.requiresFileWritePermission`：`write_file`、`edit_docx`、`edit_xlsx`、`undo_document_edit` 都设 `true`；这四个工具同时 `alwaysConfirm: true`——没有点击就拿不到写权限，`skipConfirm` 不能绕过文本写入。
- App 的确认/授权点击处理器**只在需要写回原文件时**调用 `requestWritePermission`：`edit_*` 且 `choice === 'overwrite'`，或工具是 `write_file` / `undo_document_edit`。用户选 `save_as` 时**不调用**——另存走下载，不需要文件写权限，避免多弹一次无意义的授权。
- 按返回状态分流：`granted` 继续；`prompt`（含激活失效）提示再点一次“授权写入”；`denied` 提示去站点设置允许或重新绑定，重复点击不会恢复；`missing` 提示重新绑定。
- 覆盖写入成功后，`createWritable` 的 `NotAllowedError` 只作为兜底：说明权限在确认与执行之间失效，提示重新授权；不要提示重新绑定。

---

## 11. 安全与数据保护

| 威胁 | 对策 |
| --- | --- |
| XML 注入 | 所有文本经 `escapeXml`（`& < > " '`）；新节点用 DOM 创建，不拼未转义字符串（生成器除外，生成器也统一走转义函数） |
| 公式注入 | 只有以 `=` 开头的字符串变成公式；不执行、不预览公式；文件打开后由 Excel 计算，用户已确认生成内容 |
| zip 炸弹 | 解包前校验条目数 ≤ 4096、单条 ≤ 64MB、总量 ≤ 150MB、压缩比 ≤ 100:1（复用解析包常量） |
| 覆盖错文件 | 只接受当前会话已绑定的文件名；确认摘要写明文件名与操作数；写前 mtime 校验；另存路径完全不碰原文件 |
| 写坏原文件 | 只改目标 part；写入是 `createWritable` 的原子替换；内存保留原文供撤销 |
| 文件被占用 | 捕获 `NoModificationAllowedError`（以及锁相关的 `InvalidStateError`），提示关闭 Word/WPS 后重试 |
| 写入授权未完成（prompt） | 激活失效或尚未授权：提示再点一次“授权写入”，不要提示重新绑定 |
| 写权限被拒绝（denied） | 站点级拒绝：提示去站点设置允许或重新绑定，不提供无意义的重试 |
| 句柄写权限 | 写权限在确认条“覆盖原文件”的点击里用 `requestPermission({mode:'readwrite'})` 获取；工具内不预检、不调用需要手势的 API，只捕获 `NotAllowedError` 兜底 |
| 签名/宏 | 签名失效与宏保留都记 warning，不静默 |
| 大数据内存 | 编辑 10MB xlsx / 25MB docx 时整包在内存中；沿用解析包上限，Worker 化后续再做 |
| 隐私 | 生成与编辑都在本机；撤销字节只在内存 |

---

## 12. UI 与 i18n

- 绑定/文件 chip 不变；编辑成功后 chip 的大小与时间通过 `updateFileMeta` 刷新。
- 确认条：摘要（本地化）+ 保存方式按钮（`另存为新文件` / `覆盖原文件`）+「详情」展开原始参数；`forceConfirm` 时隐藏“自动执行”提示。
- 保存方式默认焦点在「另存为新文件」；「覆盖原文件」用危险色，并在按钮上方再写一句“原文件将被替换”。
- 成功 banner：覆盖时 `已修改《合同.docx》，可撤销`；另存时 `已另存为《合同（修改版）.docx》（下载）`；`FilePreview` 底部增加「撤销上次编辑」按钮（仅有覆盖快照时可用）。
- 文件预览：编辑后若对话框开着，关闭并提示重新打开，或提供刷新按钮；v1 采用“关闭后重开”。
- 错误文案：文件被占用（`NoModificationAllowedError`）、写入授权未完成（prompt，提示再点一次）、写权限被拒绝（denied，提示站点设置/重新绑定）、文件已变更、旧格式不支持、合并单元格不可写、锚点未找到。
- i18n 新增（中英各一份）：

```
file.createDone / file.createOverwriteConfirm
file.editConfirmTitle / file.editConfirmDetail
file.saveAs / file.overwriteOriginal / file.saveAsHint
file.editDone / file.saveAsDone / file.editUndo / file.editUndoDone
file.editLocked / file.editChangedExternally / file.editUnsupported
file.editPermissionDenied / file.authorizeWrite / file.editPermissionRetry
sidepanel.autoConfirmHint   // 改为“页面操作自动执行；文档覆盖仍需确认”
```

---

## 13. 提示词

在 `SYSTEM_PROMPT` 的文件相关段落追加：

```
Document creation: use create_docx with markdown for Word files, create_xlsx with sheet rows for
spreadsheets. Document editing: use edit_docx for text/paragraph/table-cell changes and edit_xlsx for
cell values or appended rows on files the user has bound. The user chooses whether to overwrite the
original or save a new file when confirming; do not ask them in chat. .doc/.xls can only be read — do
not offer to convert them; tell the user to save a modern copy in Word/WPS first. Never claim a
document was written unless the tool returned ok; report warnings such as formatting-collapsed.
```

---

## 14. 代码改动清单

| 路径 | 动作 | 说明 |
| --- | --- | --- |
| `packages/office-writer/package.json` | 新增 | `main`/`types`/`exports` 指向 `src/index.ts`；依赖 `docx`、`fflate`、`@xmldom/xmldom`、`xlsx`、`office-parser: workspace:*`；devDependencies 加 `@types/node`；`typecheck` 脚本 |
| `packages/office-writer/tsconfig.json` | 新增 | 继承根配置；`include: ["src/**/*"]`；`types: ["node"]` 供测试读 fixture |
| `packages/office-writer/src/index.ts` | 新增 | 导出 `createDocx`、`createXlsx`、`editDocx`、`editXlsx`、错误与类型 |
| `.../src/markdown.ts` | 新增 | Markdown 子集 → 块模型 |
| `.../src/docx/create.ts` | 新增 | 块模型 → `docx` 库 API（`Document` / `Packer`） |
| `.../src/docx/edit.ts` | 新增 | xmldom 手术：替换/追加/插入/删除/表格单元格 |
| `.../src/xlsx/create.ts` | 新增 | SheetJS 生成工作簿 |
| `.../src/xlsx/edit.ts` | 新增 | sheet XML 单元格写入、追加行、calcChain 处理 |
| `.../src/zip.ts` | 新增 | 全量读/写 zip，条目顺序与上限校验 |
| `.../src/xml.ts` | 新增 | `DOMParser`/`XMLSerializer` 封装、转义、A1 解析 |
| `.../src/limits.ts` / `errors.ts` | 新增 | 写上限、`OfficeWriteError` |
| `.../src/*.test.ts` | 新增 | 见 §15 |
| `apps/chrome-extension/package.json` | 依赖 | 加 `office-writer: workspace:*` |
| `apps/chrome-extension/src/shared/file-system-access.d.ts` | 改 | 补 `FileSystemHandle.queryPermission` / `requestPermission` 与 `FileSystemPermissionMode`；TS 5.7 的 `lib.dom.d.ts` 没有这两个方法，当前声明只有 `showOpenFilePicker`，不补会编译失败 |
| `apps/chrome-extension/src/shared/file-handle-store.ts` | 改 | 新增同步 `getLiveFileHandle` 与异步 `requestWritePermission`（活句柄优先，缺失时一次 IDB 读取） |
| `apps/chrome-extension/src/sidepanel/office-write-tools.ts` | 新增 | `createOfficeWriteTools(sessionId)`，四个工具 + 撤销；`edit_*` / `undo_*` 设 `requiresFileWritePermission` + `alwaysConfirm`；`create_*` 走下载，仅 `overwrite` 时 `alwaysConfirm(args)` |
| `apps/chrome-extension/src/sidepanel/office-edit-history.ts` | 新增 | 一步撤销快照 |
| `apps/chrome-extension/src/sidepanel/office-tools.ts` | 改 | `LoadedOfficeFile` 增加 `handle`；复用 `loadBoundOfficeFile` |
| `apps/chrome-extension/src/sidepanel/file-tools.ts` | 改 | `resolveDownloadName` 增加默认扩展名；新增 `downloadBytes`；`mimeForDownload` 增加两种 MIME；`write_file` 加 `alwaysConfirm` + `requiresFileWritePermission` |
| `apps/chrome-extension/src/sidepanel/office-write-tools.test.ts` | 新增 | 保存方式、确认选择、下载冲突、写权限与 mtime 中止 |
| `apps/chrome-extension/src/sidepanel/office-edit-history.test.ts` | 新增 | 快照上限、撤销、二次撤销 |
| `apps/chrome-extension/src/sidepanel/office-cache.ts` | 改 | 增加按会话 + 文件名清理 |
| `apps/chrome-extension/src/sidepanel/App.tsx` | 改 | 注册写工具；确认摘要与保存方式按钮；确认点击里调用 `requestWritePermission`；`skipConfirm` 对 `forceConfirm` 让路；成功 banner；按新增 4 个工具重新估算 `TOOL_SCHEMA_TOKEN_ESTIMATE` |
| `apps/chrome-extension/src/sidepanel/components/FilePreview.tsx` | 改 | 撤销按钮 |
| `apps/chrome-extension/src/shared/i18n.ts` | 改 | 新增中英文案 |
| `packages/agent-core/src/types.ts` | 改 | `AgentTool.alwaysConfirm` / `confirmationChoices` / `requiresFileWritePermission`；`ConfirmationRequest.forceConfirm` / `choices` / `requiresFileWritePermission`；`AgentToolContext.confirmationChoice`；`ConfirmationResult` |
| `packages/agent-core/src/loop.ts` | 改 | 传递 `forceConfirm` / `choices` / `requiresFileWritePermission`；归一化确认返回值，把 `choice` 注入 context |
| `docs/ai/features.md` | 改 | 实现后新增「Office 文档写入与编辑」小节 |

不动：`manifest.config.ts`（不需要新权限）、`chrome.storage` 结构、解析包的公共 API。

---

## 15. 测试与验收

### 15.1 单测（writer 包 + 工具层）

| 用例 | 断言 |
| --- | --- |
| docx 生成 | `office-parser` 反向解析后文字/表格与输入一致；`docProps` 标题正确；空文档合法 |
| docx 转义 | 文本含 `& < > " '` 与前后空格时序列化正确、无非法字符 |
| docx 编辑 replace | 单 run 命中；跨 run 在 `single_run` 下报错、`paragraph` 下成功并给 `formatting-collapsed` |
| docx 编辑结构 | append/insert/delete 位置正确；`sectPr` 仍在末尾；表格单元格替换后其余单元格不变 |
| docx 保真 | 未修改的 zip 条目（图片、页眉）字节完全一致 |
| xlsx 生成 | SheetJS 回读值、类型、公式、sheet 名、列宽正确；重名/非法名被清洗 |
| xlsx 编辑值 | 字符串/数字/布尔/公式/空值写入正确；样式 `s` 保留；`dimension` 扩展；类型切换后无残留 `t` / `v` / `is` / `f` |
| xlsx 编辑合并 | 合并区域非左上角被拒；左上角可写 |
| xlsx 公式 | 写公式后 `calcChain` 被移除、`fullCalcOnLoad="1"`、内容类型与 rels 同步清理 |
| xlsx 保真 | 含图表/图片/透视表的 fixture 编辑后，对应条目字节不变 |
| 保存方式 | `save_as` 写入下载、原文件字节不变、无撤销快照；`overwrite` 写回原文件并可撤销 |
| 确认分支 | `confirmationChoices` 透传到请求；`choice` 注入 `context`；缺省按 `save_as`；取消时不执行 |
| 上限 | 超长 markdown、超多单元格、超大文件被拒 |
| 撤销 | 快照写回后字节与编辑前一致；`writtenSize` / `writtenLastModified` 与当前文件不一致时拒绝撤销；二次撤销报错；`save_as` 的文件没有可撤销记录 |
| 下载冲突 | `overwrite: false` 时 `downloads.download` 与 `onDeterminingFilename` 都传 `uniquify`；`overwrite: true` 才传 `overwrite` |
| 默认保存方式 | 确认结果没有 `choice` 时按 `save_as` 执行，原文件字节不变 |
| 写权限（App 层） | `write_file` / `edit_*` / `undo_*` 都走 `requestWritePermission`；`save_as` 不触发授权；`prompt` 再点可成功、`denied` 不提供重试；拒绝则不写、原文件字节不变 |

分层落点：docx/xlsx 生成与编辑、上限、保真在 `packages/office-writer/src/*.test.ts`；保存方式、`confirmationChoices`、默认 `save_as`、下载冲突、写权限与 mtime 中止在 `apps/chrome-extension/src/sidepanel/office-write-tools.test.ts`；撤销快照上限与恢复在 `office-edit-history.test.ts`；确认返回值归一化与 `forceConfirm` 在 `packages/agent-core/src/loop.test.ts`；`getLiveFileHandle` / `requestWritePermission` 的同步命中、IDB 回填与 `SecurityError` 映射在 `apps/chrome-extension/src/shared/file-handle-store.test.ts`。

### 15.2 兼容性验收（人工，P0/P1 必做）

- 生成的 docx：Microsoft Word、WPS Office、LibreOffice 三者打开无“修复”提示，标题/列表/表格显示正常；
- 生成的 xlsx：Excel、WPS 打开无修复，公式可计算；
- 编辑真实文档：
  - 带图片与页眉的 `.docx`，替换一段文字后图片、页眉、样式不变；
  - 带图表与条件格式的 `.xlsx`，改两个单元格后图表与格式不变，Excel 重算正确；
  - `.docm` / `.xlsm`：宏仍在，编辑后 Word/Excel 能打开；
- 文件打开状态下编辑：提示“文件被占用”，不产生半截文件；
- 外部修改后编辑：提示“文件已变更”，不覆盖；
- 编辑确认条：选“另存为新文件”后原文件不动、下载出现修改版；选“覆盖原文件”后原文件更新且可撤销；
- 文本写入（`write_file`）首次确认同样弹写入授权；拒绝则原文件不变，不再出现“重新绑定”；
- 用户拒绝写入授权后再点“覆盖原文件”：`denied` 提示去站点设置/重新绑定，不反复弹授权；若只是激活失效（`prompt`），再点一次应成功；
- 关闭“确认”开关后：页面操作直接执行，文档覆盖/另存仍弹选择；
- 浏览器重启后首次覆盖：点“覆盖原文件”时弹出写入授权，允许则写入，拒绝则原文件不动；不再出现“请重新绑定”。
- 撤销前用外部程序改一下文件：点“撤销”应被拒绝并提示文件已变更，而不是覆盖外部改动。

### 15.3 性能目标

| 场景 | 目标 |
| --- | --- |
| 生成 10 万字 Markdown 的 docx | < 800ms |
| 生成 2 万单元格的 xlsx | < 1s |
| 编辑 10MB docx（替换 10 处） | < 2s |
| 编辑 5MB xlsx（改 100 个单元格） | < 1s |
| 撤销 | < 1s |

### 15.4 完成前必跑

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm map:check
pnpm docs:check
```

并人工加载未打包扩展，确认下载、覆盖、确认条与撤销在真实 Chrome 中可用。

---

## 16. 实施阶段

| 阶段 | 内容 | 产出 | 人日 |
| --- | --- | --- | --- |
| P0 验证 | `docx` 库在扩展页可运行（无 Node polyfill / CSP 问题），生成的文档在 Word/WPS/LibreOffice 打开无修复；xmldom 对真实 docx “解析→序列化→打开”无损，且 `@xmldom/xmldom` 在 Vite + CRXJS 下无需 polyfill 即可打包；含图表/图片的 xlsx 手术编辑后 Excel 打开正常；`Blob` + `chrome.downloads` 下载二进制可用且 `uniquify` 在 `onDeterminingFilename` 下同样生效；确认条“另存/覆盖”分支可跑通；浏览器重启后首次覆盖的写授权流程（点击 → `requestPermission` → `createWritable`）可跑通，`write_file` 也走同一流程，拒绝时原文件不动 | 一页验证记录 + 必要方案调整 | 0.5–1 |
| P1 新建 | `office-writer` 骨架、Markdown→`docx` API、SheetJS→xlsx、`downloadBytes`、两个 create 工具、artifact 登记、单测 | 能生成并下载 docx/xlsx | 2–3 |
| P2 docx 编辑 | `edit_docx` 五种操作、`alwaysConfirm` + 保存方式选择、mtime 校验、覆盖快照、`write_file` 接入共享写权限（`alwaysConfirm` + `requiresFileWritePermission` + App 授权钩子）、单测（撤销工具本身在 P4） | 能安全地改文字/段落/单元格；文本写入的授权链一并修好 | 2–3 |
| P3 xlsx 编辑 | 单元格写入、追加行、calcChain/重算、合并与共享公式拒绝、`edit_xlsx` 工具、单测 | 能改单元格 | 2 |
| P4 收尾 | `undo_document_edit` 工具（含写权限）与预览按钮、缓存清理、i18n、提示词 | 可发布 | 1–2 |

**提交切分**：P1（写包 + 新建）、P2（docx 编辑 + 保存方式/撤销）、P3（xlsx 编辑）、P4（体验收尾）各自独立提交。

---

## 17. 风险与备选

| 风险 | 影响 | 概率 | 对策 |
| --- | --- | --- | --- |
| `docx` 库输出在 Word/WPS 的兼容性 | 个别样式渲染不同 | 低 | 锁 `9.16.2`；P0 三端打开验证；不满足就降级样式（只用 Heading/表格/纯文本） |
| xmldom 序列化改变命名空间/属性，Word 报错 | 编辑后文档损坏 | 中 | P0 用真实文档做往返验证；必要时改用 XML 片段级替换；整篇重建只能作为用户明确同意后的最后手段，不能自动降级 |
| xlsx 手术写坏 XML | Excel 打不开/丢数据 | 中 | 单测覆盖 dimension/calcChain/合并；P0 用真实工作簿；撤销保底 |
| 文件被 Word/WPS 占用 | 写入失败 | 高 | 明确错误文案；提示关闭后重试 |
| 句柄权限在重启后失效 | 编辑、撤销、文本写入不可用 | 高 | 共享 `requestWritePermission`：在确认点击里先申请；拒绝则中止；工具内捕获 `NotAllowedError` 兜底；不把“重新绑定”当恢复手段 |
| 文本写入改为每次确认 | 自动模式下多一次点击 | 中 | 授权链必须有点击；文案说明；后续可做“本次会话已授权”的短路（仍需浏览器激活） |
| 编辑期间文件被外部修改 | 覆盖用户的新内容 | 低 | 写前 mtime/size 校验 |
| 撤销只在内存 | 关闭侧边栏后无法回退 | 中 | 文案说明；重要文件建议先复制 |
| 公式注入 / 打开时联网计算 | 安全边界模糊 | 低 | 只有 `=` 前缀成公式；确认后写入；不自动打开文件 |
| 大文档内存峰值 | 侧边栏卡顿 | 中 | 沿用 25MB/10MB 上限；Worker 化后续再做 |
| 模型一次输出不够写长文 | 只能生成短文档 | 中 | 提示词要求“一次生成完整文档”；超长文档分章生成列为后续能力 |

**备选方案**：

| 方案 | 为什么不用 |
| --- | --- |
| 自建最小 OOXML 包 | 600–800 行代码与“Word 修复”兼容性风险，只为省 60–90KB gzip，不划算 |
| 用 SheetJS `write` 做 xlsx 编辑 | 会整包重写，图表/图片/透视表可能丢失 |
| 用解析结果 + 生成器重建 docx 来“编辑” | 丢格式，且本期不做格式转换 |
| 服务端 LibreOffice 转换 | 违背无后端与本地隐私约束 |

---

## 附录 A：docx 库生成骨架

```ts
const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType } =
  await import('docx')

const HEADING = [
  HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6,
]

function toBlock(block: Block): Paragraph | Table {
  switch (block.kind) {
    case 'heading':
      return new Paragraph({
        heading: HEADING[block.level - 1],
        children: [new TextRun(block.text)],
      })
    case 'listItem':
      return new Paragraph({
        bullet: { level: block.level },
        children: inlineRuns(block.text),
      })
    case 'paragraph':
      return new Paragraph({ children: inlineRuns(block.text) })
    case 'table':
      return new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: block.rows.map((cells, rowIndex) =>
          new TableRow({
            children: cells.map(
              (cell) =>
                new TableCell({
                  children: [
                    new Paragraph({
                      children: [new TextRun({ text: cell, bold: rowIndex === 0 })],
                    }),
                  ],
                }),
            ),
          }),
        ),
      })
  }
}
```

## 附录 B：一次编辑的调用序列

```
用户：把「合同.docx」里的「甲方」全部改成「委托方」，并在最后加一句“本合同自双方签字之日起生效。”

→ list_bound_files
← 合同.docx · 2.1MB · docx

→ read_office_outline {"file_name":"合同.docx"}
← 6 节；第 6 节「签署」…

→ read_office_content {"file_name":"合同.docx","section":6}
← 文本…

→ edit_docx {
    "file_name":"合同.docx",
    "operations":[
      {"op":"replace_text","find":"甲方","replace":"委托方","all":true},
      {"op":"append_paragraph","text":"本合同自双方签字之日起生效。"}
    ]
  }
   [确认条] 「合同.docx」：2 个操作（替换全部「甲方」、追加 1 段）
            [另存为新文件]  [覆盖原文件]  [取消]
   用户点「另存为新文件」
← 已另存为《合同（修改版）.docx》（下载），原文件未改动

（若用户点「覆盖原文件」，返回“已修改，可撤销”，可用 undo_document_edit 恢复）
```

## 附录 C：xlsx 写单元格前后对比

改 `B2` 为字符串、`C2` 为数字、`D2` 为公式：

```xml
<!-- 之前 -->
<row r="2"><c r="B2" s="3" t="s"><v>14</v></c><c r="C2"><v>900</v></c></row>

<!-- 之后 -->
<row r="2">
  <c r="B2" s="3" t="inlineStr"><is><t xml:space="preserve">华东</t></is></c>
  <c r="C2"><v>1200</v></c>
  <c r="D2"><f>B2*C2</f></c>
</row>
```

`B2` 保留 `s="3"` 的样式；`sharedStrings.xml` 不动；同时删除 `xl/calcChain.xml` 并在 `xl/workbook.xml` 写入：

```xml
<calcPr calcId="191029" fullCalcOnLoad="1"/>
```
