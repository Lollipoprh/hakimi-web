# Office 文档解析 · P0 验证记录

| 项目 | 内容 |
| --- | --- |
| 日期 | 2026-11-29 |
| 对应方案 | `office-document-parsing.md`（已冻结） |
| 环境 | Windows，Node v24.21.0，pnpm 12.14.0，Vite 6.4.5 + @crxjs/vite-plugin 3 |
| 结论 | 技术选型成立；xlsx 上限 10MB 保留；`word/document.xml` 上限由 40MB 下调至 20MB |

## 1. 依赖与供应链

| 库 | 实际版本 | 来源 | 结果 |
| --- | --- | --- | --- |
| fflate | 0.8.3 | npm | 通过 |
| fast-xml-parser | 5.12.1 | npm | 通过 |
| cfb | 1.2.2 | npm | 通过（自带类型，无需 `@types/cfb`） |
| xlsx (SheetJS CE) | 0.20.3 | `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` | CDN 可达；lockfile 含完整 integrity（sha512-oLDq3jw7…） |

声明位置：`packages/office-parser/package.json`（pnpm 隔离式 node_modules）；应用侧只加 `office-parser: workspace:*`。

## 2. vitest 最小样例

`packages/office-parser/src/p0.smoke.test.ts` 一次通过（67ms）：

- fflate：`zipSync` → `unzipSync` 带条目 filter（docx 白名单机制）往返正确
- fast-xml-parser：按 §6.2 的完整选项解析，`removeNSPrefix` 后局部名为 `document/body/p/r/t`，`trimValues: false` 保住 `' hi '` 前后空格
- cfb：`cfb_new` + `cfb_add('WordDocument')` → `CFB.write` → `CFB.read` 往返正确
- xlsx：动态 `import('xlsx')`，`aoa_to_sheet` → `write` → `read`（`dense: true` 等设计选项）往返正确，中文表名与 `!ref` 正常

## 3. Vite + CRXJS 打包（Side Panel）

方法：在 `src/sidepanel/main.tsx` 临时加 `void import('office-parser')`，`pnpm build`，验证后已撤销该临时 import。

- **cfb / fflate / fast-xml-parser 均无 fs / crypto / stream polyfill 需求，构建零警告通过**
- `xlsx` 独立 chunk：`dist/assets/xlsx-*.js` **499.85 kB（gzip 163.09 kB）**，懒加载成立，不进首屏
- cfb + fflate + fast-xml-parser + 探针被打成独立懒加载 chunk **111.90 kB（gzip 41.47 kB）**；Side Panel 主 chunk 仅从 109.34 kB 增至 110.78 kB（+1.44 kB），首屏基本无增量
- 构建耗时 6.65s，`dist/manifest.json` 权限无变化
- 未闭环：扩展页运行时动态 chunk 的加载（CSP）需人工 `chrome://extensions` 加载验证（自动化工具无法操作该页面）

## 4. cfb OLE / WordDocument 流（合成样本）

`scripts/p0-doc-probe.mjs`：合成 Word 97 容器（WordDocument + 1Table，含 FIB 与 CLX/PlcPcd）。

- cfb 写入 → 重读后流完整，FIB 字段（`wIdent=0xA5EC`、`nFib=0x00C1`、`fWhichTblStm=1`、`fcMin/fcMac/ccpText/fcClx/lcbClx`）全部自洽
- UTF-16LE 文本按 `fcMin` 偏移还原一致
- 注意：cfb 会自动附加 `\u0001Sh33tJ5` 元数据流，sniff 时按流名白名单判断即可
- 仅验证容器层；片段表抽取逻辑在 P2 实现

## 5. xlsx 解析耗时（SheetJS 0.20.3）

`scripts/p0-bench-xlsx.mjs`，读取选项与 §6.3 一致（`dense/cellText/cellNF/...`）：

| 形状 | 文件 | 行数 | 单元格 | 读取耗时 |
| --- | --- | --- | --- | --- |
| 高熵文本（随机长字符串） | 10.46MB | 20,000 | 24 万 | 830ms |
| 高熵文本 | 4.94MB | 9,560 | 11.5 万 | 461ms |
| 高熵文本 | 9.99MB | 19,120 | 23 万 | **2,314ms** |
| 数字为主（整数 + 两位小数） | 7.10MB | 20,000 | 24 万 | 575ms |
| 数字为主 | 10.05MB | 28,169 | 33.8 万 | **1,587ms** |

结论：**10MB 上限保留**。两种真实形状 10MB 均在 1.6–2.3s，即便普通笔记本慢 3 倍也在 8s 目标内，距离 20s 工具超时余量充足。无需下调，也不上调（10MB 已覆盖目标场景）。

## 6. docx 管线耗时（fflate + fast-xml-parser）

`scripts/p0-bench-docx.mjs`。25MB docx 的字节主要是媒体，CPU 成本在 `document.xml`，因此直接校准 XML 上限。测试形状：每段带 `pPr/pStyle` + 60 字符随机文本。

| document.xml | 段落数 | 压缩包 | 白名单解压 | XML 解析（preserveOrder） | 堆内存 |
| --- | --- | --- | --- | --- | --- |
| 2.99MB | 20,000 | 0.86MB | 38ms | 303ms | 57MB |
| 20.03MB | 133,779 | 5.74MB | 157ms | **2,405ms** | 232MB |
| 40.06MB | 267,559 | 11.49MB | 855ms | **9,267ms** | 412MB |

结论：**`word/document.xml` 上限由 40MB 下调至 20MB**。40MB 仅 XML 解析就 9.3s（解压合计约 10.1s），普通笔记本慢 2–3 倍必然撞 20s 工具超时；20MB 本机合计约 2.6s，慢机 3 倍约 7.8s，仍在 8s 目标内。该上限已回写方案 §5.7 / §8 / §12.2。

附带结论：XML 解析是单线程同步大头，P4 的 Worker 化对 docx 比对 xlsx 更必要。

## 7. 未闭环项

| 事项 | 状态 | 需要 |
| --- | --- | --- |
| 20–30 份真实 `.doc` 抽取率初测（§12.4 门槛） | 未做 | 用户提供真实语料；合成样本无法代表真实 Word 97/2000/2003 产物（快速保存、代码页、嵌套表格） |
| 25MB docx 整包端到端耗时 | 未做 | 依赖 P1 的 docx 渲染实现；本记录已校准其主要成本（XML 解析） |
| Side Panel 内动态 chunk 运行时加载 | 未做 | 人工加载未打包扩展验证 |
| 真实 `.docx` / `.xlsx` 各 20 份回归 | 未做 | 随 P1/P2 语料一起收集 |

## 8. 复跑命令

```bash
pnpm vitest run packages/office-parser/src/p0.smoke.test.ts
node packages/office-parser/scripts/p0-doc-probe.mjs
node --max-old-space-size=6144 packages/office-parser/scripts/p0-bench-xlsx.mjs
node --max-old-space-size=6144 packages/office-parser/scripts/p0-bench-xlsx.mjs --numeric-only
node --max-old-space-size=8192 packages/office-parser/scripts/p0-bench-docx.mjs
```
