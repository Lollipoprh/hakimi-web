// 界面语言的解析与文案表。
//
// 两层语言来源，互相独立：
// 1. manifest 层（扩展名称、应用商店描述、工具栏提示）：由 Chrome 在加载扩展时
//    按浏览器 UI 语言从 public/_locales 解析 __MSG_*__，本文件管不到；
// 2. 界面层（侧边栏与设置页自己渲染的文案）：走本文件，优先级为
//    「用户在设置页显式选择 > 浏览器 UI 语言（chrome.i18n.getUILanguage()）」。
//
// 只支持 zh / en 两种。新增语言时：补一份 messages.json，
// 再给 MESSAGES 加一张表，并扩展 Lang 联合类型。

export type Lang = 'zh' | 'en'

/** auto 表示跟随 Chrome 的界面语言 */
export type LangPref = 'auto' | Lang

/** 用户显式选择的语言保存在这里；未设置或值非法时按 auto 处理 */
export const UI_LANGUAGE_KEY = 'uiLanguage'

const zh = {
  'common.save': '保存',
  'common.saved': '已保存',
  'common.savedAt': '上次保存：{time}',
  'common.reset': '重置',
  'common.cancel': '取消',
  'common.delete': '删除',
  'common.edit': '编辑',
  'common.loading': '加载中…',
  'common.settings': '设置',
  'common.confirm': '确定',
  'common.close': '关闭',

  'sidepanel.noProvider': '未配置供应商',
  'sidepanel.translateNeedsToolCalls':
    '当前供应商未启用 Tool Calls，无法直接修改页面；请在设置中启用后再试',
  'sidepanel.translateStartFailed': '无法自动启动整页翻译，请在侧边栏中重试',
  'sidepanel.switchSession': '切换会话',
  'sidepanel.newSession': '新建',
  'sidepanel.deleteSession': '删除',
  'sidepanel.clearChat': '清空',
  'sidepanel.addFile': '添加文件',
  'sidepanel.addImage': '添加图片…',
  'sidepanel.captureRegion': '截取页面区域…',
  'sidepanel.regionHint': '拖动选择截图区域，Esc 取消',
  'sidepanel.regionReady': '已进入选区模式，请在页面上拖动选择',
  'sidepanel.regionStartFailed': '无法启动截图，请确认目标页面在前台后重试',
  'sidepanel.regionCaptureFailed': '截图失败或区域无效，请重试',
  'sidepanel.regionTimeout': '截图选区已超时，请重试',
  'sidepanel.addFileToSession': '添加文件（绑定到会话）',
  'sidepanel.removeImage': '移除图片',
  'sidepanel.imageLimit': '每条消息最多 {count} 张图片',
  'sidepanel.imageUnsupported': '「{name}」格式不支持，请转为 JPG 或 PNG',
  'sidepanel.imageTooLarge': '「{name}」超过 15MB',
  'sidepanel.imageFailed': '读取「{name}」失败，请重试',
  'sidepanel.imageCount': '{count}/{max} 张图片',
  'sidepanel.pageQuoteLabel': '页面引用',
  'sidepanel.pageQuoteImages': '· 含 {count} 个图片链接',
  'sidepanel.pageQuoteRemove': '移除页面引用',
  'sidepanel.imageOnlyGoal': '查看图片',
  'sidepanel.dropToBind': '拖拽图片到对话，其他文件用于绑定',
  'sidepanel.dropFileUnsupported': '无法读取拖入的文件，请使用「添加文件」',
  'sidepanel.dropFileFailed': '文件绑定失败，请重试或使用「添加文件」',
  'sidepanel.unbind': '解绑',

  'palette.title': '命令面板',
  'palette.placeholder': '搜索会话、命令或模型',
  'palette.sessions': '会话',
  'palette.commands': '命令',
  'palette.models': '模型',
  'palette.other': '其他',
  'palette.empty': '没有匹配项',
  'palette.messageCount': '{count} 条',
  'palette.footerHint': '↑↓ 选择 · Enter 执行 · Esc 关闭',
  'palette.openSettings': '打开设置',
  'palette.openTasks': '任务记录',
  'palette.newSession': '新建会话',
  'palette.rename': '重命名当前会话',
  'palette.hint': '{shortcut} 打开命令面板',

  'artifact.title': '产物',
  'artifact.count': '{count} 个',
  'artifact.show': '显示',
  'artifact.hint': '文件保存在系统下载目录，这里只记录文件名。',

  'file.previewTitle': '文件预览：{name}',
  'file.undoEdit': '撤销上次编辑',
  'file.previewBinary': '该文件不是纯文本，暂不支持预览。',
  'file.previewFailed': '读取失败，可能是文件访问权限已失效，请重新绑定。',
  'file.previewTruncated': '内容较长，仅显示前 {lines} 行（共 {total} 行）。',
  'file.modified': '修改于 {time}',
  'sidepanel.usageInput': '输入',
  'sidepanel.usageContext': '当前上下文',
  'sidepanel.usageOutput': '输出',
  'sidepanel.usageWindow': '窗口',
  'sidepanel.grantSite': '授权当前站点',
  'sidepanel.notAuthorized': '当前页面尚未授权，无法操作',
  'sidepanel.checkpointNotice':
    '上次任务已中断（第 {rounds} 轮）。可以继续完成它，或清除这条提示。',
  'sidepanel.resume': '继续',
  'sidepanel.resumeTask':
    '继续完成刚才被中断的任务。先确认已经完成的部分，再从断点继续，不要重复已完成的步骤。',
  'sidepanel.dismiss': '清除',
  'sidepanel.awaitingConfirmation': '等待确认：',
  'sidepanel.run': '确认执行',
  'sidepanel.deny': '拒绝',
  'sidepanel.saveAs': '另存为新文件',
  'sidepanel.overwriteOriginal': '覆盖原文件',
  'sidepanel.saveAsHint': '「覆盖原文件」会替换原文件，可在本会话内撤销',
  'sidepanel.authorizeWrite': '允许并授权写入',
  'sidepanel.writePermissionRetry': '写入授权未完成，请再点一次「允许并授权写入」',
  'sidepanel.writePermissionDenied': '写入权限已被拒绝，请在站点设置中允许访问后重新绑定文件',
  'sidepanel.writePermissionMissing': '文件句柄已失效，请重新绑定该文件',
  'sidepanel.writePermissionReadOnly':
    '该文件是 HTTP 下载到会话的只读副本，不能覆盖；请选择「另存为」或重新绑定磁盘上的原文件',
  'sidepanel.confirmEditDocx': '「{file}」：{count} 个文档操作——请选择保存方式',
  'sidepanel.confirmEditXlsx': '「{file}」：将修改工作表「{sheet}」——请选择保存方式',
  'sidepanel.confirmCreate': '将生成「{file}」到下载目录',
  'sidepanel.confirmWriteFile': '将写入「{file}」，点击后可能需要浏览器写入授权',
  'sidepanel.confirmUndo': '将把「{file}」恢复为上次覆盖前的内容，需要浏览器写入授权。',
  'sidepanel.undoDone': '已撤销对「{file}」的上次编辑',
  'sidepanel.noProviderTitle': '尚未配置模型供应商',
  'sidepanel.openSettings': '前往设置',
  'sidepanel.emptyChatTitle': '开始一个新任务',
  'sidepanel.emptyChatHint':
    '可以让我读取当前页面、填写表单、整理资料或翻译整页内容。',
  'sidepanel.suggestTranslate': '把当前页面翻译成{language}',
  'sidepanel.suggestTranslateTask':
    '把当前页面翻译成{language}，只改页面，不要在对话里贴译文。',
  'sidepanel.suggestSummarize': '总结这个页面的要点',
  'sidepanel.suggestSummarizeTask': '总结这个页面的要点，用简短的分点回答，不要修改页面。',
  'sidepanel.suggestTable': '把页面主要内容整理成表格',
  'sidepanel.suggestTableTask': '把页面里的主要内容整理成表格，不要修改页面。',
  'sidepanel.tasks': '任务记录',
  'sidepanel.backToChat': '返回对话',
  'sidepanel.noSession': '尚未选择会话',
  'sidepanel.statusRunning': '运行中',
  'sidepanel.statusAwaiting': '待确认',
  'sidepanel.deleteSessionAction': '删除当前会话',
  'sidepanel.renameSession': '重命名',
  'sidepanel.renameTitle': '重命名会话',
  'sidepanel.renamePlaceholder': '会话名称',
  'sidepanel.renameFailed': '重命名失败，请重试',
  'sidepanel.sessionSearch': '搜索会话',
  'sidepanel.sessionNoMatch': '没有匹配的会话',
  'sidepanel.inputPlaceholder': '输入问题，Enter 发送，Shift+Enter 换行',
  'sidepanel.inputPlaceholderNoProvider': '请先配置供应商',
  'sidepanel.confirmMode': '需确认',
  'sidepanel.autoMode': '自动执行',
  'sidepanel.autoModeOnTitle': '已开启：全局自动执行风险操作（不再弹窗确认）',
  'sidepanel.autoModeOffTitle': '允许全局自动执行风险操作（默认关闭）',
  'sidepanel.runPolicy': '运行策略',
  'sidepanel.runPolicyTitle': '设置页面操作确认方式与网络请求采集',
  'sidepanel.executionGroup': '执行权限',
  'sidepanel.captureGroup': '网络采集',
  'sidepanel.captureOn': '开启',
  'sidepanel.captureOff': '关闭',
  'sidepanel.clearCaptured': '清空本页网络记录',
  'sidepanel.confirmHttpRequest': '确认向 {url} 发起 {method} 请求',
  'sidepanel.httpAllow': '允许',
  'sidepanel.httpAllowWithCookie': '允许并携带 Cookie',
  'sidepanel.httpCookieNote': '默认不携带站点 Cookie；需要登录态时请选择「允许并携带 Cookie」。',
  'sidepanel.httpCookieRequested':
    '模型请求携带当前站点的 Cookie；只有选择「允许并携带 Cookie」才会真正发送。',
  'sidepanel.httpPrivateWarning': '目标是内网或本机地址，请确认这是你信任的地址。',
  'sidepanel.httpPortWarning': '目标使用了非常规端口，请确认这是预期地址。',
  'sidepanel.autoRecognizeMedia': '自动识别媒体',
  'sidepanel.autoRecognizeMediaTitle': '选择模型可以主动识别的媒体类型；不勾选时仅在你明确要求时读取',
  'sidepanel.mediaKindImage': '图片',
  'sidepanel.streaming': '流式输出',
  'sidepanel.nonStreaming': '非流式输出',
  'sidepanel.stop': '停止',
  'sidepanel.send': '发送',

  'options.navProviders': '供应商',
  'options.navProvidersDesc': '模型接口与密钥',
  'options.navMultimodal': '多模态模型',
  'options.navMultimodalDesc': '图片识别与图片生成模型选择',
  'options.multimodalTitle': '多模态模型',
  'options.multimodalDesc':
    '为每个模态选择一个模型。下拉只列出开启了对应能力的模型，并按供应商分组。',
  'options.navLimits': '工具限额',
  'options.navLimitsDesc': '轮次、超时等上限',
  'options.navLogs': '运行日志',
  'options.navLogsDesc': '本地任务记录',
  'options.navGeneral': '通用',
  'options.navGeneralDesc': '界面语言',
  'options.navChangelog': '版本日志',
  'options.navChangelogDesc': '版本更新记录',
  'options.providersTitle': '供应商',
  'options.providersDesc':
    '配置 OpenAI 兼容的模型供应商。所有配置只保存在本机浏览器中，不会上传。',
  'options.providerListTitle': '供应商列表',
  'options.addProvider': '新增供应商',
  'options.providersEmpty':
    '尚未配置任何供应商。至少添加一个并设为默认，侧边栏才能发起对话。',
  'options.defaultBadge': '默认',
  'options.providerMeta': '默认模型 {model} · 共 {count} 个模型 · 密钥 {key}',
  'options.providerNoModels': '尚未添加模型，侧边栏无法使用该供应商',
  'options.setDefault': '设为默认',
  'options.streaming': '流式',
  'options.nonStreaming': '非流式',
  'options.toolCallsSupported': '支持 Tool Calls',
  'options.toolCallsUnsupported': '不支持 Tool Calls',
  'options.limitsTitle': '工具限额',
  'options.limitsDesc':
    '应用级默认值。设置后，所有新发起的 Side Panel 对话都会使用这里的限额。',
  'options.maxRoundsLabel': '最大工具调用轮次（maxRounds）',
  'options.maxRoundsHint':
    '模型最多执行 N 轮「模型返回 → 工具调用」。超出即停止，避免死循环。默认 {default}。',
  'options.toolTimeoutLabel': '单工具执行超时（toolTimeoutMs，毫秒）',
  'options.toolTimeoutHint':
    '单次工具调用（点击、输入等）最长等待时间。超时视为该步失败。默认 {default} ms。',
  'options.requestTimeoutLabel': '模型请求超时（requestTimeoutMs，毫秒）',
  'options.requestTimeoutHint':
    '单次 Chat Completions 请求的最长等待时间（流式与非流式通用）。默认 {default} ms。',
  'options.reset': '恢复默认',
  'options.savedAt': '已保存于 {time}',
  'options.logsTitle': '运行日志',
  'options.logsDesc':
    '任务日志保存在本机 IndexedDB，Side Panel 的「任务记录」视图可以按会话检索。',
  'options.logStatsTitle': '本地日志统计',
  'options.clearLogs': '清空日志',
  'options.logsBody':
    '最多保留 {days} 天或 {tasks} 个任务（先到者为准），到期自动清理。日志只记录脱敏后的工具参数与结果摘要，不含页面正文、表单值、Cookie 与 API Key。',
  'options.logStats': '当前有 {tasks} 个任务、{steps} 条步骤记录。',
  'options.footerNote':
    '说明：API Key 保存在 chrome.storage.local，并非操作系统级密钥保险库，仅供个人本机使用。运行日志与会话消息存放在 IndexedDB，与配置存储相互隔离。',
  'options.generalTitle': '通用设置',
  'options.appearanceTitle': '外观',
  'options.appearanceDesc': '默认跟随系统；也可以固定为浅色或深色，修改后立即生效。',
  'options.themeLabel': '主题',
  'options.themeAuto': '跟随系统（{theme}）',
  'options.themeLight': '浅色',
  'options.themeDark': '深色',
  'options.appearanceScopeNote':
    '主题偏好保存在本机浏览器存储中，侧边栏与设置页共用同一份设置。',
  'options.languageTitle': '界面语言',
  'options.languageDesc':
    '默认跟随 Chrome 的界面语言，也可以固定为某一种。修改后侧边栏与设置页立即生效。',
  'options.languageLabel': '语言',
  'options.langAuto': '跟随 Chrome（{language}）',
  'options.langZh': '简体中文',
  'options.langEn': 'English',
  'options.languageScopeNote':
    '扩展名称、应用商店描述与工具栏提示由 Chrome 在加载扩展时按浏览器语言解析，修改语言偏好后可能需要重启浏览器或重新加载扩展。',
  'options.changelogTitle': '版本日志',
  'options.changelogDesc': '面向用户的版本更新记录，最新版本在最上方。',
  'options.changelogEmptyTitle': '暂无更新记录',
  'options.changelogEmptyDesc': '发布新版本后，这里会显示版本号、更新日期与更新内容。',

  'providerForm.editTitle': '编辑供应商',
  'providerForm.newTitle': '新增供应商',
  'providerForm.nameLabel': '名称',
  'providerForm.namePlaceholder': '例如：公司网关 / 本地模型',
  'providerForm.baseUrlHint':
    '支持根地址、带版本号地址，或完整的 /chat/completions 地址；仅支持 HTTPS，本机地址可用 HTTP。',
  'providerForm.resolvedUrl': '实际请求：{url}',
  'providerForm.apiKeyHint': '当前填入：{masked}',
  'providerForm.apiKeyPlaceholder': '仅保存在本机浏览器存储中',
  'providerForm.showKey': '显示',
  'providerForm.hideKey': '隐藏',
  'providerForm.modelsLabel': '模型列表',
  'providerForm.modelsHint':
    '每个模型单独配置能力与上下文窗口；默认模型用于新对话、连接测试与多模态识别。',
  'providerForm.colModel': '模型',
  'providerForm.colDefault': '默认',
  'providerForm.colCapabilities': '能力',
  'providerForm.modelUnnamed': '未命名模型',
  'providerForm.modelConfigToggleFor': '展开 / 收起「{model}」的配置',
  'providerForm.removeModelOf': '移除模型 {model}',
  'providerForm.capStreaming': '流式',
  'providerForm.capToolCalls': 'Tools',
  'providerForm.capVision': '图片输入',
  'providerForm.capImageGeneration': '图片生成',
  'providerForm.capNone': '仅文本',
  'providerForm.modelNameLabel': '模型名',
  'providerForm.modelPlaceholder': '填写该服务商提供的模型名',
  'providerForm.modelsEmpty': '还没有模型，手动添加或从供应商获取。',
  'providerForm.addModel': '添加模型',
  'providerForm.modelDefault': '默认',
  'providerForm.setModelDefault': '设为默认',
  'providerForm.fetchModels': '获取模型列表',
  'providerForm.fetchingModels': '获取中…',
  'providerForm.fetchModelsHint': '填写 Base URL 与 API Key 后可向该供应商获取模型列表。',
  'providerForm.fetchFailed': '获取失败：{message}',
  'providerForm.fetchEmpty': '该供应商没有返回任何模型，请手动填写。',
  'providerForm.fetchAllAdded': '供应商返回的模型都已添加。',
  'providerForm.modelsDialogTitle': '选择要添加的模型',
  'providerForm.modelsDialogHint': '勾选模型后点「添加」并入列表；已添加的模型不会重复出现。',
  'providerForm.modelsDialogSearch': '搜索模型名',
  'providerForm.modelsDialogSelectAll': '全选',
  'providerForm.modelsDialogClear': '清空',
  'providerForm.modelsDialogCount': '已选 {count} 个',
  'providerForm.modelsDialogNoMatch': '没有匹配的模型',
  'providerForm.modelsDialogAdd': '添加所选（{count}）',
  'providerForm.contextWindowLabel': '上下文窗口（tokens）',
  'providerForm.contextWindowHint': '该模型的上下文窗口上限，用于侧边栏用量进度显示',
  'providerForm.saving': '保存中…',
  'providerForm.test': '测试连接',
  'providerForm.testing': '测试中…',
  'providerForm.errName': '请填写供应商名称',
  'providerForm.errBaseUrl': '请填写 Base URL',
  'providerForm.errApiKey': '请填写 API Key',
  'providerForm.errModels': '请至少添加一个模型',
  'providerForm.errContextWindow': '请填写有效的上下文窗口（正整数）',
  'providerForm.errPermission': '未获得 {origin} 的访问权限，无法请求该地址',
  'providerForm.testResult': '{message} · 用时 {ms}ms',

  'multimodal.panelIntro':
    '为每个模态选择一个模型：下拉只列出开启了对应能力的模型，并按供应商分组。主模型本身支持该模态时优先走内建能力，不经过这里。',
  'multimodal.notConfigured': '— 未配置 —',
  'multimodal.noProviders': '请先在「供应商」中添加至少一个供应商，再来配置多模态模型。',
  'multimodal.noCapableModels': '没有模型开启该能力，请先在「供应商 → 模型列表」里勾选。',
  'multimodal.unnamedProvider': '未命名供应商',
  'multimodal.staleSelection':
    '已保存的模型不在可选列表里（可能已被删除或关闭了对应能力），请重新选择。',
  'multimodal.reset': '清除全部',
  'multimodal.imageTitle': '图片识别',
  'multimodal.imageHint': '识别桥使用的模型。主模型本身支持视觉时会优先用主模型，不经过这里。',
  'multimodal.imageGenTitle': '图片生成',
  'multimodal.imageGenHint':
    'generate_image 工具使用的模型。主模型本身能生成时会自然返回图片，不经过这里。',
  'multimodal.selectedProvider': '已选：{name} · {model}',
  'multimodal.capabilityOff': '警告：{name} · {model} 未开启对应能力，调用时会失败。',
  'multimodal.saveLimitsTitle': '已保存媒体上限',
  'multimodal.saveLimitsHint':
    '用户上传的图片、模型回复与生成工具产出的图片会按会话保存在本地，每个会话超出上限时从最旧的开始淘汰，气泡里用 [文件名] 占位。识别用的临时图片不会保存。填 0 表示不保存。',
  'multimodal.saveLimitsImages': '每会话图片上限（张）',

  'task.statusRunning': '运行中',
  'task.statusCompleted': '已完成',
  'task.statusFailed': '失败',
  'task.statusCancelled': '已取消',
  'task.statusInterrupted': '已中断',
  'task.statusRoundLimit': '达到轮次上限',

  'history.summary': '共 {count} 个任务，点击查看工具调用明细',
  'history.sessionLabel': '会话：{title}',
  'history.refresh': '刷新',
  'history.autoExpand': '宽栏自动展开',
  'history.autoExpandTip': '侧边栏足够宽时常驻显示任务记录面板；关闭后仍可用右侧拉手手动打开。',
  'history.autoExpandActive': '已生效',
  'history.autoExpandPending': '拉宽后生效',
  'history.locate': '定位',
  'history.empty': '当前会话还没有任务记录。发送任务后，工具调用步骤会显示在这里。',
  'history.readingSteps': '读取步骤…',
  'history.noSteps': '该任务没有落盘的步骤。',
  'history.roundsSteps': '{rounds} 轮 · {steps} 步',
  'history.dropped': ' · 丢弃 {count}',
  'history.stopReason': '停止原因：{reason}',
  'history.stepSuccess': '成功',
  'history.stepFailed': '失败',
  'history.truncated': '内容已截断',

  'tool.running': '执行中',
  'tool.awaitingConfirmation': '等待确认',
  'tool.success': '成功',
  'tool.error': '失败',
  'tool.errorCode': '错误码：{code}',

  'message.generating': '正在生成…',
  'message.cancelled': '（已取消）',
  'message.failed': '生成失败',
  'message.copy': '复制',
  'message.copied': '已复制',
  'message.edit': '编辑并重发',
  'message.undo': '撤销这轮对话',
  'message.undoConfirm':
    '将删除这条提问、它对应的回答、执行记录与图片，并从后续对话上下文中移除。页面上的操作和已下载的文件不会回滚。此操作不可撤销。输入框没有草稿时，原文会自动放回输入框。',
  'message.undoFailed': '撤销失败，请重试。',
  'message.undoCleanupFailed': '对话已撤销，但部分执行记录或图片未能清理，刷新后请检查。',
  'message.openImage': '查看大图',
  'message.imageMissing': '原图已从本机清理，当前显示缩略图',

  'markdown.tableRegion': '数据表格',
  'markdown.tableScrollHint': '表格较宽，可左右滑动或滚轮滚动查看',
  'markdown.tableScrollLeft': '向左滚动表格',
  'markdown.tableScrollRight': '向右滚动表格',

  'run.title': '执行记录',
  'run.retry': '重新生成这条回答',
  'run.stepCount': '{count} 步',
  'run.loading': '读取步骤…',
  'run.empty': '这一轮没有记录到工具调用',
  'run.toggle': '展开或收起执行记录',
  'run.mixSuccess': '成功 {count}',
  'run.mixError': '失败 {count}',

  'picker.switchModel': '切换供应商模型',
  'picker.selectModel': '选择模型',
  'picker.unnamed': '未命名供应商',

  'sidepanel.localDataFailed': '本地会话数据读取失败，可尝试重新打开侧边栏。',
  'sidepanel.granted': '已授权当前站点，请重新发送任务。',
  'sidepanel.grantDenied': '授权被拒绝，无法读取或操作当前页面。',
  'sidepanel.confirmClear': '确定清空当前对话吗？',
  'sidepanel.clearDialogTitle': '清空对话',
  'sidepanel.confirmDeleteSession': '删除当前会话及其任务记录？',
  'sidepanel.confirmDeleteSessionNamed': '删除会话「{title}」？该会话的消息与任务记录会一并删除。',
  'sidepanel.deleteSessionRow': '删除会话',
  'sidepanel.deleteDialogTitle': '删除会话',
  'sidepanel.autoModeDialogTitle': '开启自动执行',
  'sidepanel.sessionLoadFailed': '会话加载失败，请重试。',
  'sidepanel.newSessionFailed': '新建会话失败，请重试。',
  'sidepanel.deleteSessionFailed': '删除会话失败，请重试。',
  'sidepanel.skipConfirmWarning':
    '⚠️ 风险提示\n\n开启后，模型执行 click / fill / submit 等副作用动作时将不再弹窗确认，页面上的任何操作都会自动执行。\n\n请确认当前网站可信、模型指令可控。继续？',
  'sidepanel.fileBound': '已绑定文件「{name}」',
  'sidepanel.bindFileFailed': '绑定文件失败',
  'sidepanel.unbindFileFailed': '解绑文件失败，请重试',
  'sidepanel.modelPermissionDenied': '未获得模型服务的访问权限，无法执行任务',
  'sidepanel.pagePermissionDenied': '未获得当前网页的访问权限，本次任务无法读取或操作页面',
  'sidepanel.agentFailed': '工具调用流程失败',
  'sidepanel.roundLimit':
    '已达到 {rounds} 轮工具调用上限，任务已停止。已完成 {calls} 次工具调用。',
  'sidepanel.cancelled': '已取消',
  'sidepanel.slash.helpTitle': '可用指令',
  'sidepanel.slash.unknown': '未识别的指令 {name}，输入 /help 查看可用指令',
  'sidepanel.slash.busy': '任务进行中，请结束后再执行指令',
  'sidepanel.slash.compactDone':
    '已压缩：{before} 条消息 → 摘要约 {tokens} tokens',
  'sidepanel.slash.compactEmpty': '当前没有可压缩的任务记录',
  'sidepanel.slash.compactDesc': '把会话历史压缩为摘要',
  'sidepanel.slash.memoryDesc': '查看下次请求将注入的记忆',
  'sidepanel.slash.helpDesc': '列出可用指令',
  'sidepanel.slash.clearDesc': '清空当前会话',
  'sidepanel.memory.title': '下次请求将注入的记忆块',
  'sidepanel.memory.empty': '当前没有可注入的记忆。',

  'options.loadProvidersFailed': '读取配置失败：{message}',
  'options.loadLimitsFailed': '读取限额失败：{message}',
  'options.saveFailed': '保存失败：{message}',
  'options.deleteFailed': '删除失败：{message}',
  'options.setDefaultFailed': '设置默认供应商失败：{message}',
  'options.clearLogsFailed': '清空日志失败：{message}',
  'options.saveLimitsFailed': '保存限额失败：{message}',
  'options.confirmDeleteProvider': '确定删除「{name}」吗？该操作不可撤销。',
  'options.confirmClearLogs': '确定清空全部本地运行日志吗？该操作不可撤销。',
  'options.confirmResetLimits':
    '确定恢复到默认值？\n\nmaxRounds: {rounds} 轮\ntoolTimeoutMs: {toolTimeout} ms\nrequestTimeoutMs: {requestTimeout} ms',
  'options.errMaxRounds': '最大工具调用轮次必须是正整数',
  'options.errToolTimeout': '单工具执行超时必须是不小于 1000 的整数（毫秒）',
  'options.errRequestTimeout': '模型请求超时必须是不小于 5000 的整数（毫秒）',
  'options.joinErrors': '；',
} as const

export type MessageKey = keyof typeof zh

const en: Record<MessageKey, string> = {
  'common.save': 'Save',
  'common.saved': 'Saved',
  'common.savedAt': 'Last saved: {time}',
  'common.reset': 'Clear all',
  'common.cancel': 'Cancel',
  'common.delete': 'Delete',
  'common.edit': 'Edit',
  'common.loading': 'Loading…',
  'common.settings': 'Settings',
  'common.confirm': 'Confirm',
  'common.close': 'Close',

  'sidepanel.noProvider': 'No provider configured',
  'sidepanel.translateNeedsToolCalls':
    'The current provider does not support tool calls, so the page cannot be edited in place. Enable tool calls in settings and try again.',
  'sidepanel.translateStartFailed': 'Could not start the page translation. Please retry from the side panel.',
  'sidepanel.switchSession': 'Switch session',
  'sidepanel.newSession': 'New',
  'sidepanel.deleteSession': 'Delete',
  'sidepanel.clearChat': 'Clear',
  'sidepanel.addFile': 'Add file',
  'sidepanel.addImage': 'Add image…',
  'sidepanel.captureRegion': 'Capture page region…',
  'sidepanel.regionHint': 'Drag to select a region; press Esc to cancel',
  'sidepanel.regionReady': 'Selection mode active: drag on the page to choose a region',
  'sidepanel.regionStartFailed': 'Could not start capture. Make sure the target tab is in front and try again.',
  'sidepanel.regionCaptureFailed': 'Capture failed or the selection is invalid. Try again.',
  'sidepanel.regionTimeout': 'Region selection timed out. Try again.',
  'sidepanel.addFileToSession': 'Add file (bind to session)',
  'sidepanel.removeImage': 'Remove image',
  'sidepanel.imageLimit': 'Up to {count} images per message',
  'sidepanel.imageUnsupported': '“{name}” is not a supported image format; use JPG or PNG',
  'sidepanel.imageTooLarge': '“{name}” is larger than 15MB',
  'sidepanel.imageFailed': 'Failed to read “{name}”. Try again.',
  'sidepanel.imageCount': '{count}/{max} images',
  'sidepanel.pageQuoteLabel': 'Page reference',
  'sidepanel.pageQuoteImages': '· {count} image link(s)',
  'sidepanel.pageQuoteRemove': 'Remove page reference',
  'sidepanel.imageOnlyGoal': 'Inspect image',
  'sidepanel.dropToBind': 'Drop images into the chat; other files will be bound',
  'sidepanel.dropFileUnsupported': 'Cannot read the dropped file; use "Add file" instead',
  'sidepanel.dropFileFailed': 'Failed to bind the file; try again or use "Add file"',
  'sidepanel.unbind': 'Unbind',

  'palette.title': 'Command palette',
  'palette.placeholder': 'Search sessions, commands or models',
  'palette.sessions': 'Sessions',
  'palette.commands': 'Commands',
  'palette.models': 'Models',
  'palette.other': 'Other',
  'palette.empty': 'No matches',
  'palette.messageCount': '{count} msgs',
  'palette.footerHint': '↑↓ to select · Enter to run · Esc to close',
  'palette.openSettings': 'Open settings',
  'palette.openTasks': 'Task records',
  'palette.newSession': 'New session',
  'palette.rename': 'Rename this session',
  'palette.hint': '{shortcut} for the command palette',

  'artifact.title': 'Artifacts',
  'artifact.count': '{count}',
  'artifact.show': 'Show',
  'artifact.hint': 'Files stay in your Downloads folder; only their names are recorded here.',

  'file.previewTitle': 'Preview: {name}',
  'file.undoEdit': 'Undo last edit',
  'file.previewBinary': 'This file is not plain text, so it cannot be previewed.',
  'file.previewFailed': 'Could not read the file; access may have expired, so bind it again.',
  'file.previewTruncated': 'Showing the first {lines} of {total} lines.',
  'file.modified': 'modified {time}',
  'sidepanel.usageInput': 'Input',
  'sidepanel.usageContext': 'Current context',
  'sidepanel.usageOutput': 'Output',
  'sidepanel.usageWindow': 'Window',
  'sidepanel.grantSite': 'Grant access to this site',
  'sidepanel.notAuthorized': 'This page is not authorized yet; cannot operate on it',
  'sidepanel.checkpointNotice':
    'The previous task was interrupted (round {rounds}). You can resume it, or dismiss this notice.',
  'sidepanel.resume': 'Resume',
  'sidepanel.resumeTask':
    'Continue the task that was interrupted. Check what is already done, then resume from there without repeating finished steps.',
  'sidepanel.dismiss': 'Dismiss',
  'sidepanel.awaitingConfirmation': 'Awaiting confirmation: ',
  'sidepanel.run': 'Run',
  'sidepanel.deny': 'Deny',
  'sidepanel.saveAs': 'Save as new file',
  'sidepanel.overwriteOriginal': 'Overwrite original',
  'sidepanel.saveAsHint':
    '"Overwrite original" replaces the bound file; the previous content can be undone in this session.',
  'sidepanel.authorizeWrite': 'Allow and authorize write',
  'sidepanel.writePermissionRetry':
    'Write permission is not active yet. Click "Allow and authorize write" again.',
  'sidepanel.writePermissionDenied':
    'Write permission was denied. Allow file access in site settings, then rebind the file.',
  'sidepanel.writePermissionMissing':
    'The file handle is no longer available. Rebind the file.',
  'sidepanel.writePermissionReadOnly':
    'This file is a read-only copy downloaded into the session. Choose “Save as” or bind the original file instead.',
  'sidepanel.confirmEditDocx':
    '"{file}": {count} document operation(s) — choose how to save',
  'sidepanel.confirmEditXlsx':
    '"{file}": will modify sheet "{sheet}" — choose how to save',
  'sidepanel.confirmCreate': 'Will create "{file}" in Downloads',
  'sidepanel.confirmWriteFile':
    'Will write "{file}"; the browser may ask you to authorize writing.',
  'sidepanel.confirmUndo':
    '"{file}" will be restored to its content before the last overwrite; write authorization is required.',
  'sidepanel.undoDone': 'Restored "{file}" to its previous content',
  'sidepanel.noProviderTitle': 'No model provider configured',
  'sidepanel.openSettings': 'Open settings',
  'sidepanel.emptyChatTitle': 'Start a new task',
  'sidepanel.emptyChatHint':
    'Ask me to read this page, fill in a form, summarise material, or translate the whole page.',
  'sidepanel.suggestTranslate': 'Translate this page into {language}',
  'sidepanel.suggestTranslateTask':
    'Translate this page into {language}. Edit the page in place and do not paste the translation into the chat.',
  'sidepanel.suggestSummarize': 'Summarise the key points of this page',
  'sidepanel.suggestSummarizeTask':
    'Summarise the key points of this page as a short bullet list. Do not modify the page.',
  'sidepanel.suggestTable': 'Turn the main content into a table',
  'sidepanel.suggestTableTask':
    'Turn the main content of this page into a table. Do not modify the page.',
  'sidepanel.tasks': 'Tasks',
  'sidepanel.backToChat': 'Back to chat',
  'sidepanel.noSession': 'No session selected',
  'sidepanel.statusRunning': 'Running',
  'sidepanel.statusAwaiting': 'Needs approval',
  'sidepanel.deleteSessionAction': 'Delete session',
  'sidepanel.renameSession': 'Rename',
  'sidepanel.renameTitle': 'Rename session',
  'sidepanel.renamePlaceholder': 'Session name',
  'sidepanel.renameFailed': 'Rename failed, please try again',
  'sidepanel.sessionSearch': 'Search sessions',
  'sidepanel.sessionNoMatch': 'No matching sessions',
  'sidepanel.inputPlaceholder': 'Ask a question — Enter to send, Shift+Enter for a new line',
  'sidepanel.inputPlaceholderNoProvider': 'Configure a provider first',
  'sidepanel.confirmMode': 'Ask first',
  'sidepanel.autoMode': 'Auto-run',
  'sidepanel.autoModeOnTitle': 'Enabled: risky actions run automatically (no confirmation)',
  'sidepanel.autoModeOffTitle': 'Allow risky actions to run automatically (off by default)',
  'sidepanel.runPolicy': 'Run policy',
  'sidepanel.runPolicyTitle': 'Choose action confirmation and network capture',
  'sidepanel.executionGroup': 'Execution',
  'sidepanel.captureGroup': 'Network capture',
  'sidepanel.captureOn': 'On',
  'sidepanel.captureOff': 'Off',
  'sidepanel.clearCaptured': 'Clear this page’s captures',
  'sidepanel.confirmHttpRequest': 'Send a {method} request to {url}?',
  'sidepanel.httpAllow': 'Allow',
  'sidepanel.httpAllowWithCookie': 'Allow with cookies',
  'sidepanel.httpCookieNote':
    'Cookies are not sent by default; choose “Allow with cookies” only when the address needs your login session.',
  'sidepanel.httpCookieRequested':
    'The model asked to include site cookies; they are sent only if you choose “Allow with cookies”.',
  'sidepanel.httpPrivateWarning': 'Target is a private or local address. Confirm you trust it.',
  'sidepanel.httpPortWarning': 'Target uses a non-standard port. Confirm this is intended.',
  'sidepanel.autoRecognizeMedia': 'Auto-recognize media',
  'sidepanel.autoRecognizeMediaTitle':
    'Choose which media the model may inspect proactively; unchecked types are read only when you explicitly ask',
  'sidepanel.mediaKindImage': 'Images',
  'sidepanel.streaming': 'Streaming',
  'sidepanel.nonStreaming': 'Non-streaming',
  'sidepanel.stop': 'Stop',
  'sidepanel.send': 'Send',

  'options.navProviders': 'Providers',
  'options.navProvidersDesc': 'Model endpoints and keys',
  'options.navMultimodal': 'Multimodal Models',
  'options.navMultimodalDesc': 'Media provider selection',
  'options.multimodalTitle': 'Multimodal Models',
  'options.multimodalDesc':
    'Pick one model per media kind. The dropdown only lists models with that capability enabled, grouped by provider.',
  'options.navLimits': 'Limits',
  'options.navLimitsDesc': 'Rounds and timeouts',
  'options.navLogs': 'Logs',
  'options.navLogsDesc': 'Local task records',
  'options.navGeneral': 'General',
  'options.navGeneralDesc': 'Interface language',
  'options.navChangelog': 'Version log',
  'options.navChangelogDesc': 'Release notes',
  'options.providersTitle': 'Providers',
  'options.providersDesc':
    'Configure OpenAI-compatible model providers. Everything stays in this browser and is never uploaded.',
  'options.providerListTitle': 'Provider list',
  'options.addProvider': 'Add provider',
  'options.providersEmpty':
    'No provider configured yet. Add at least one and set it as default before chatting in the side panel.',
  'options.defaultBadge': 'Default',
  'options.providerMeta': 'Default model {model} · {count} models · key {key}',
  'options.providerNoModels': 'No models added yet; the side panel cannot use this provider',
  'options.setDefault': 'Set default',
  'options.streaming': 'Streaming',
  'options.nonStreaming': 'Non-streaming',
  'options.toolCallsSupported': 'Tool calls supported',
  'options.toolCallsUnsupported': 'Tool calls not supported',
  'options.limitsTitle': 'Limits',
  'options.limitsDesc':
    'Application-wide defaults. New Side Panel conversations use these limits.',
  'options.maxRoundsLabel': 'Max tool-call rounds (maxRounds)',
  'options.maxRoundsHint':
    'How many "model reply → tool call" rounds the model may run. It stops when exceeded, avoiding infinite loops. Default {default}.',
  'options.toolTimeoutLabel': 'Tool timeout (toolTimeoutMs, ms)',
  'options.toolTimeoutHint':
    'Maximum wait for a single tool call (click, type, …). A timeout counts as a failed step. Default {default} ms.',
  'options.requestTimeoutLabel': 'Request timeout (requestTimeoutMs, ms)',
  'options.requestTimeoutHint':
    'Maximum wait for one Chat Completions request (streaming and non-streaming alike). Default {default} ms.',
  'options.reset': 'Reset to defaults',
  'options.savedAt': 'Saved at {time}',
  'options.logsTitle': 'Logs',
  'options.logsDesc':
    'Task logs are stored in the local IndexedDB and can be browsed per session from the side panel “Tasks” view.',
  'options.logStatsTitle': 'Local log statistics',
  'options.clearLogs': 'Clear logs',
  'options.logsBody':
    'Keeps at most {days} days or {tasks} tasks (whichever comes first) and prunes the rest automatically. Logs only contain redacted tool arguments and result summaries — never page text, form values, cookies or API keys.',
  'options.logStats': '{tasks} tasks and {steps} step records are stored right now.',
  'options.footerNote':
    'Note: API keys live in chrome.storage.local, which is not an OS-level secret vault, so use this on a personal machine only. Run logs and session messages live in IndexedDB, isolated from the config store.',
  'options.generalTitle': 'General',
  'options.appearanceTitle': 'Appearance',
  'options.appearanceDesc':
    'Follow the system by default, or pin light/dark. Changes apply immediately.',
  'options.themeLabel': 'Theme',
  'options.themeAuto': 'Follow system ({theme})',
  'options.themeLight': 'Light',
  'options.themeDark': 'Dark',
  'options.appearanceScopeNote':
    'The theme preference is stored in local browser storage and shared by the side panel and this page.',
  'options.languageTitle': 'Interface language',
  'options.languageDesc':
    'Follow Chrome by default, or pin one language. Changes apply to the side panel and this page immediately.',
  'options.languageLabel': 'Language',
  'options.langAuto': 'Follow Chrome ({language})',
  'options.langZh': '简体中文',
  'options.langEn': 'English',
  'options.languageScopeNote':
    'The extension name, store description and toolbar tooltip are resolved by Chrome from the browser language when the extension loads, so changing the language preference may require restarting the browser or reloading the extension.',
  'options.changelogTitle': 'Version log',
  'options.changelogDesc': 'User-facing release notes, newest version first.',
  'options.changelogEmptyTitle': 'No release notes yet',
  'options.changelogEmptyDesc':
    'Once a new version ships, its version, date and changes will appear here.',

  'providerForm.editTitle': 'Edit provider',
  'providerForm.newTitle': 'Add provider',
  'providerForm.nameLabel': 'Name',
  'providerForm.namePlaceholder': 'e.g. company gateway / local model',
  'providerForm.baseUrlHint':
    'Accepts a root URL, a versioned URL, or a full /chat/completions URL. HTTPS only; local addresses may use HTTP.',
  'providerForm.resolvedUrl': 'Effective request: {url}',
  'providerForm.apiKeyHint': 'Currently set: {masked}',
  'providerForm.apiKeyPlaceholder': 'Stored only in this browser',
  'providerForm.showKey': 'Show',
  'providerForm.hideKey': 'Hide',
  'providerForm.modelsLabel': 'Models',
  'providerForm.modelsHint':
    'Capabilities and the context window are configured per model. The default model is used for new chats, connection tests, and multimodal recognition.',
  'providerForm.colModel': 'Model',
  'providerForm.colDefault': 'Default',
  'providerForm.colCapabilities': 'Capabilities',
  'providerForm.modelUnnamed': 'Unnamed model',
  'providerForm.modelConfigToggleFor': 'Show or hide settings for {model}',
  'providerForm.removeModelOf': 'Remove model {model}',
  'providerForm.capStreaming': 'Stream',
  'providerForm.capToolCalls': 'Tools',
  'providerForm.capVision': 'Vision',
  'providerForm.capImageGeneration': 'Image gen',
  'providerForm.capNone': 'Text only',
  'providerForm.modelNameLabel': 'Model name',
  'providerForm.modelPlaceholder': 'The model name this provider offers',
  'providerForm.modelsEmpty': 'No models yet. Add one manually or fetch the list from the provider.',
  'providerForm.addModel': 'Add model',
  'providerForm.modelDefault': 'Default',
  'providerForm.setModelDefault': 'Make default',
  'providerForm.fetchModels': 'Fetch model list',
  'providerForm.fetchingModels': 'Fetching…',
  'providerForm.fetchModelsHint': 'Fill in the Base URL and API Key to fetch the model list.',
  'providerForm.fetchFailed': 'Fetch failed: {message}',
  'providerForm.fetchEmpty': 'The provider returned no models; enter one manually.',
  'providerForm.fetchAllAdded': 'Every model the provider returned is already added.',
  'providerForm.modelsDialogTitle': 'Select models to add',
  'providerForm.modelsDialogHint':
    'Tick the models and press Add. Models that are already configured are not listed again.',
  'providerForm.modelsDialogSearch': 'Search model names',
  'providerForm.modelsDialogSelectAll': 'Select all',
  'providerForm.modelsDialogClear': 'Clear',
  'providerForm.modelsDialogCount': '{count} selected',
  'providerForm.modelsDialogNoMatch': 'No matching model',
  'providerForm.modelsDialogAdd': 'Add selected ({count})',
  'providerForm.contextWindowLabel': 'Context window (tokens)',
  'providerForm.contextWindowHint':
    'The model context window limit, used by the side panel usage meter',
  'providerForm.saving': 'Saving…',
  'providerForm.test': 'Test connection',
  'providerForm.testing': 'Testing…',
  'providerForm.errName': 'Enter a provider name',
  'providerForm.errBaseUrl': 'Enter a Base URL',
  'providerForm.errApiKey': 'Enter an API Key',
  'providerForm.errModels': 'Add at least one model',
  'providerForm.errContextWindow': 'Enter a valid context window (positive integer)',
  'providerForm.errPermission': 'No permission for {origin}; cannot call that URL',
  'providerForm.testResult': '{message} · took {ms}ms',

  'multimodal.panelIntro':
    'Pick one model per media kind. The dropdown only lists models with that capability enabled, grouped by provider. If the main model already supports that media kind natively, it is used directly instead.',
  'multimodal.notConfigured': '— Not configured —',
  'multimodal.noProviders': 'Add at least one provider under Providers first, then come back here.',
  'multimodal.noCapableModels':
    'No model has this capability enabled. Turn it on under Providers → model list.',
  'multimodal.unnamedProvider': 'Unnamed provider',
  'multimodal.staleSelection':
    'The saved model is no longer selectable (deleted or capability disabled). Pick another one.',
  'multimodal.reset': 'Clear all',
  'multimodal.imageTitle': 'Image recognition',
  'multimodal.imageHint':
    'Model used by the recognition bridge. If the main model supports vision it is used directly instead.',
  'multimodal.imageGenTitle': 'Image generation',
  'multimodal.imageGenHint':
    'Model used by the generate_image tool. If the main model can generate images natively, those are returned directly.',
  'multimodal.selectedProvider': 'Selected: {name} · {model}',
  'multimodal.capabilityOff':
    'Warning: {name} · {model} does not have this capability enabled; calls will fail.',
  'multimodal.saveLimitsTitle': 'Saved media limits',
  'multimodal.saveLimitsHint':
    'Images you upload, plus images returned by the model or the generation tool, are saved per session. When a session exceeds its limit, the oldest images are removed and replaced by a [filename] placeholder in the bubble. Temporary recognition images are never saved. Set 0 to disable saving.',
  'multimodal.saveLimitsImages': 'Images per session',

  'task.statusRunning': 'Running',
  'task.statusCompleted': 'Completed',
  'task.statusFailed': 'Failed',
  'task.statusCancelled': 'Cancelled',
  'task.statusInterrupted': 'Interrupted',
  'task.statusRoundLimit': 'Round limit reached',

  'history.summary': '{count} tasks — click one to see its tool calls',
  'history.sessionLabel': 'Session: {title}',
  'history.refresh': 'Refresh',
  'history.autoExpand': 'Auto expand when wide',
  'history.autoExpandTip':
    'Keep task records docked on the right once the side panel is wide enough. When off, open them with the pull tab on the right edge.',
  'history.autoExpandActive': 'Active',
  'history.autoExpandPending': 'Needs a wider panel',
  'history.locate': 'Locate',
  'history.empty':
    'No task records in this session yet. Tool-call steps appear here after you send a task.',
  'history.readingSteps': 'Loading steps…',
  'history.noSteps': 'This task has no persisted steps.',
  'history.roundsSteps': '{rounds} rounds · {steps} steps',
  'history.dropped': ' · {count} dropped',
  'history.stopReason': 'Stop reason: {reason}',
  'history.stepSuccess': 'OK',
  'history.stepFailed': 'Failed',
  'history.truncated': 'Content truncated',

  'tool.running': 'Running',
  'tool.awaitingConfirmation': 'Awaiting approval',
  'tool.success': 'Done',
  'tool.error': 'Failed',
  'tool.errorCode': 'Error code: {code}',

  'message.generating': 'Generating…',
  'message.cancelled': ' (cancelled)',
  'message.failed': 'Generation failed',
  'message.copy': 'Copy',
  'message.copied': 'Copied',
  'message.edit': 'Edit and resend',
  'message.undo': 'Undo this turn',
  'message.undoConfirm':
    'This deletes your prompt, its reply, the run log and images from this session and from future context. Page actions and downloaded files are not rolled back. This cannot be undone. The prompt text is restored to the composer when the composer has no draft.',
  'message.undoFailed': 'Undo failed. Please try again.',
  'message.undoCleanupFailed':
    'The turn was removed, but some run logs or images could not be cleaned up. Refresh to check.',
  'message.openImage': 'Open image',
  'message.imageMissing': 'The original was removed from this device; showing the thumbnail',

  'markdown.tableRegion': 'Data table',
  'markdown.tableScrollHint': 'Wide table — scroll sideways to see the rest',
  'markdown.tableScrollLeft': 'Scroll table left',
  'markdown.tableScrollRight': 'Scroll table right',

  'run.title': 'Run',
  'run.retry': 'Regenerate this answer',
  'run.stepCount': '{count} steps',
  'run.loading': 'Loading steps…',
  'run.empty': 'No tool calls were recorded in this run',
  'run.toggle': 'Expand or collapse the run log',
  'run.mixSuccess': '{count} done',
  'run.mixError': '{count} failed',

  'picker.switchModel': 'Switch provider model',
  'picker.selectModel': 'Select model',
  'picker.unnamed': 'Unnamed provider',

  'sidepanel.localDataFailed':
    'Failed to read local session data. Try reopening the side panel.',
  'sidepanel.granted': 'Site access granted — please resend the task.',
  'sidepanel.grantDenied': 'Permission denied; the page cannot be read or operated on.',
  'sidepanel.confirmClear': 'Clear the current conversation?',
  'sidepanel.clearDialogTitle': 'Clear conversation',
  'sidepanel.confirmDeleteSession': 'Delete this session and its task records?',
  'sidepanel.confirmDeleteSessionNamed':
    'Delete “{title}”? Its messages and task records will be removed too.',
  'sidepanel.deleteSessionRow': 'Delete session',
  'sidepanel.deleteDialogTitle': 'Delete session',
  'sidepanel.autoModeDialogTitle': 'Enable auto-run',
  'sidepanel.sessionLoadFailed': 'Failed to load the session. Please try again.',
  'sidepanel.newSessionFailed': 'Failed to create a session. Please try again.',
  'sidepanel.deleteSessionFailed': 'Failed to delete the session. Please try again.',
  'sidepanel.skipConfirmWarning':
    '⚠️ Risk notice\n\nOnce enabled, side-effecting actions such as click / fill / submit run without a confirmation dialog — anything on the page executes automatically.\n\nMake sure you trust this site and control the model instructions. Continue?',
  'sidepanel.fileBound': 'Bound file “{name}”',
  'sidepanel.bindFileFailed': 'Failed to bind the file',
  'sidepanel.unbindFileFailed': 'Failed to unbind the file. Please try again',
  'sidepanel.modelPermissionDenied':
    'No permission for the model service; the task cannot run',
  'sidepanel.pagePermissionDenied':
    'No permission for the current page; this task cannot read or operate it',
  'sidepanel.agentFailed': 'The tool-calling flow failed',
  'sidepanel.roundLimit':
    'Reached the {rounds}-round tool-call limit, so the task stopped. {calls} tool calls completed.',
  'sidepanel.cancelled': 'Cancelled',
  'sidepanel.slash.helpTitle': 'Available commands',
  'sidepanel.slash.unknown': 'Unknown command {name}. Type /help to list available commands',
  'sidepanel.slash.busy': 'A task is running; run commands after it finishes',
  'sidepanel.slash.compactDone':
    'Compacted: {before} messages → summary of about {tokens} tokens',
  'sidepanel.slash.compactEmpty': 'No task records to compact',
  'sidepanel.slash.compactDesc': 'Compact the conversation history into a summary',
  'sidepanel.slash.memoryDesc': 'Preview the memory injected into the next request',
  'sidepanel.slash.helpDesc': 'List available commands',
  'sidepanel.slash.clearDesc': 'Clear the current session',
  'sidepanel.memory.title': 'Memory injected into the next request',
  'sidepanel.memory.empty': 'No memory to inject right now.',

  'options.loadProvidersFailed': 'Failed to read configuration: {message}',
  'options.loadLimitsFailed': 'Failed to read limits: {message}',
  'options.saveFailed': 'Failed to save: {message}',
  'options.deleteFailed': 'Failed to delete: {message}',
  'options.setDefaultFailed': 'Failed to set the default provider: {message}',
  'options.clearLogsFailed': 'Failed to clear logs: {message}',
  'options.saveLimitsFailed': 'Failed to save limits: {message}',
  'options.confirmDeleteProvider': 'Delete “{name}”? This cannot be undone.',
  'options.confirmClearLogs': 'Clear all local run logs? This cannot be undone.',
  'options.confirmResetLimits':
    'Reset to defaults?\n\nmaxRounds: {rounds}\ntoolTimeoutMs: {toolTimeout} ms\nrequestTimeoutMs: {requestTimeout} ms',
  'options.errMaxRounds': 'Max tool-call rounds must be a positive integer',
  'options.errToolTimeout': 'Tool timeout must be an integer of at least 1000 ms',
  'options.errRequestTimeout': 'Request timeout must be an integer of at least 5000 ms',
  'options.joinErrors': '; ',
}

const MESSAGES: Record<Lang, Record<MessageKey, string>> = { zh, en }

export function isLangPref(value: unknown): value is LangPref {
  return value === 'auto' || value === 'zh' || value === 'en'
}

/** 浏览器界面语言 → 本扩展支持的两种语言；非中文一律回落到英文 */
export function detectLang(): Lang {
  const raw =
    typeof chrome !== 'undefined' && chrome.i18n
      ? chrome.i18n.getUILanguage()
      : typeof navigator !== 'undefined'
        ? navigator.language
        : 'en'
  return raw.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

export function resolveLang(pref: LangPref): Lang {
  return pref === 'auto' ? detectLang() : pref
}

/** 读取用户语言偏好；读不到时按 auto 处理，不让 i18n 阻断页面渲染 */
export async function loadLangPref(): Promise<LangPref> {
  try {
    const stored = await chrome.storage.local.get(UI_LANGUAGE_KEY)
    const value = stored[UI_LANGUAGE_KEY]
    return isLangPref(value) ? value : 'auto'
  } catch {
    return 'auto'
  }
}

export async function saveLangPref(pref: LangPref): Promise<void> {
  await chrome.storage.local.set({ [UI_LANGUAGE_KEY]: pref })
}

/**
 * 取一条文案。key 在目标语言缺失时回落到中文，再缺失则原样返回 key，
 * 便于在界面上直接看出漏翻的条目。
 * 占位符写法为 {name}，未提供的占位符保持原样。
 */
export function translate(
  lang: Lang,
  key: MessageKey,
  vars?: Record<string, string | number>,
): string {
  const template = MESSAGES[lang][key] ?? zh[key] ?? key
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  )
}

/** 语言下拉框的选项顺序；label 由调用方用 translate 生成 */
export const LANG_PREF_VALUES: readonly LangPref[] = ['auto', 'zh', 'en']
