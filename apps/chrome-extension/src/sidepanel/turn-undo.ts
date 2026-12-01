// 撤销「最后一轮对话」的目标选择。
//
// 撤销以整轮为单位：从末尾找到最后一条真正的用户消息，把它和它之后的所有消息
// （回答、运行块、指令回执）一起移出会话上下文。只允许最后一轮，因为删掉更早的
// 轮次会让后面的消息继续引用一个已经消失的提问，模型上下文会自相矛盾。
//
// 纯函数：不读存储、不依赖 React，便于单测。

export interface TurnMessage {
  id: string
  role: 'user' | 'assistant'
  /** 指令回执等仅存在于界面的提示；永远不会成为一轮的起点 */
  kind?: 'notice'
  /** 助手回复对应的运行任务 */
  taskId?: string
}

export interface UndoableTurn<M extends TurnMessage = TurnMessage> {
  /** 发起这一轮的用户消息；撤销后把它的文字与引用放回输入框 */
  user: M
  /** 需要从会话与上下文中删除的消息 id，按出现顺序 */
  removedIds: string[]
  /** 这一轮产生的运行任务 id，用于删除任务账本 */
  taskIds: string[]
}

/**
 * 找出可撤销的最后一轮；没有用户消息时返回 null。
 * 末尾的指令回执跟着整轮一起删除，避免留下一张指向已删对话的卡片。
 */
export function findUndoableTurn<M extends TurnMessage>(
  messages: readonly M[],
): UndoableTurn<M> | null {
  let userIndex = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role === 'user' && message.kind !== 'notice') {
      userIndex = index
      break
    }
  }
  if (userIndex < 0) return null

  const turn = messages.slice(userIndex)
  const taskIds = new Set<string>()
  for (const message of turn) {
    if (message.role === 'assistant' && message.taskId) taskIds.add(message.taskId)
  }

  return {
    user: messages[userIndex],
    removedIds: turn.map((message) => message.id),
    taskIds: [...taskIds],
  }
}
