/** 写路径自己的业务上限；文件体积与 zip 上限复用 office-parser 的常量。 */
export const MAX_MARKDOWN_CHARS = 300_000

/** 单次编辑调用允许的操作数 / 单元格数 / 追加行数 */
export const MAX_EDIT_OPERATIONS = 50
export const MAX_REPLACE_CHARS = 10_000
export const MAX_CELLS_PER_EDIT = 1_000
export const MAX_APPEND_ROWS = 5_000

/** 新建工作簿上限 */
export const MAX_SHEETS = 20
export const MAX_CELLS = 100_000
export const MAX_ROWS_PER_SHEET = 50_000
export const MAX_COLUMNS_PER_SHEET = 200
export const MAX_XLSX_BYTES = 20 * 1024 * 1024

/** Excel 单元格文本上限 */
export const MAX_CELL_CHARS = 32_767

/** 列宽估算范围 */
export const MIN_COLUMN_WIDTH = 8
export const MAX_COLUMN_WIDTH = 50
