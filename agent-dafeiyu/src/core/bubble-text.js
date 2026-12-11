import { CompanionMessageKind, CompanionState } from './protocol.js'
import { statusCopyLibrary } from './status-copy.js'
import { WHISPER_LINES } from './whisper-lines.js'
import { toolBubbleScene, validCommandScene } from './bubble-scenes.js'

export const BUBBLE_GROUPS = Object.freeze({
  thinking: { label: '思考中（通用）', defaults: statusCopyLibrary.thinking },
  working: { label: '干活中（通用兜底）', defaults: statusCopyLibrary.working },
  waiting: { label: '等待确认（通用）', defaults: statusCopyLibrary.waiting },
  done: { label: '本轮结束', defaults: statusCopyLibrary.success },
  error: { label: '整轮出错', defaults: statusCopyLibrary.error },
  chatter: { label: '碎碎念（空闲时）', defaults: WHISPER_LINES.generic },
  preparing: { label: '收到任务／准备开工', defaults: statusCopyLibrary.preparing },
  reading: { label: '读取文件', defaults: ['我先把相关文件读明白～', '正在阅读文件里的内容～'] },
  searching: { label: '搜索项目／查找文件', defaults: statusCopyLibrary.searching },
  webSearch: { label: '搜索网络', defaults: ['我去网上找找相关资料～', '正在搜索网上的线索～'] },
  browsing: { label: '读取网页', defaults: ['这一页的说明，我仔细看看～', '正在读取网页上的信息～'] },
  editing: { label: '修改／写入文件', defaults: statusCopyLibrary.editing },
  commanding: { label: '执行命令', defaults: statusCopyLibrary.commanding },
  testing: { label: '运行测试', defaults: statusCopyLibrary.testing },
  building: { label: '构建项目', defaults: ['正在构建项目，等结果回来～', '构建工具正在忙，稍等一下～'] },
  checking: { label: '代码／类型检查', defaults: ['正在检查代码和类型～', '先过一遍检查，再看反馈～'] },
  agent: { label: '委派协作任务', defaults: ['这一步请协作伙伴来帮忙～', '协作任务已交出，等待反馈～'] },
  results: { label: '整理工具结果', defaults: statusCopyLibrary.result },
  question: { label: '等你回答／决定', defaults: ['这里想听听你的意见～', '小鱼有个问题，等你回答～'] },
  approval: { label: '等待权限批准', defaults: statusCopyLibrary.approval },
  toolError: { label: '单次工具失败', defaults: statusCopyLibrary.toolError },
  stopped: { label: '已停止／中断', defaults: statusCopyLibrary.stopped },
  idle: { label: '空闲待命（状态气泡）', defaults: statusCopyLibrary.idle },
})
const MAX_LINES = 50
const MAX_LINE_LENGTH = 60
const FALLBACK_GROUPS = Object.freeze({
  preparing: 'thinking', results: 'thinking',
  reading: 'working', searching: 'working', webSearch: 'working', browsing: 'working', editing: 'working',
  commanding: 'working', testing: 'working', building: 'working', checking: 'working', agent: 'working',
  question: 'waiting', approval: 'waiting', toolError: 'error',
})
const PRECISE_ERRORS = new Set([
  'rate_limit', 'overloaded', 'server_error', 'authentication_failed', 'oauth_org_not_allowed',
  'cloud_credential_error', 'billing_error', 'account_on_hold', 'invalid_request', 'model_not_found', 'max_output_tokens',
])

export function sanitizeBubbleText(value) {
  const clean = {}
  for (const key of Object.keys(BUBBLE_GROUPS)) {
    const lines = Array.isArray(value?.[key]) ? value[key] : []
    const kept = lines.filter(line => typeof line === 'string')
      .map(line => line.trim().slice(0, MAX_LINE_LENGTH)).filter(Boolean).slice(0, MAX_LINES)
    const unchanged = kept.length === BUBBLE_GROUPS[key].defaults.length
      && kept.every((line, index) => line === BUBBLE_GROUPS[key].defaults[index])
    if (kept.length > 0 && !unchanged) clean[key] = kept
  }
  return clean
}

export function bubbleTextView(custom) {
  return Object.entries(BUBBLE_GROUPS).map(([key, group]) => ({
    key, label: group.label, lines: custom[key] ?? [...group.defaults], custom: Boolean(custom[key]),
  }))
}

export function bubbleGroupOf(message) {
  if (message.kind === CompanionMessageKind.PULSE) {
    if (message.state === CompanionState.SUCCESS) return 'done'
    if (message.state === CompanionState.ERROR) return message.errorCode ? 'toolError' : 'error'
    return undefined
  }
  if (message.kind !== CompanionMessageKind.STATE) return undefined
  if (message.state === CompanionState.ERROR) {
    // Never obscure an actionable API error with a generic character line.
    if (PRECISE_ERRORS.has(message.errorType) || message.reasonKind === 'max-tokens') return undefined
    return 'error'
  }
  if (message.state === CompanionState.WAITING) return message.phase === 'approval' ? 'approval' : message.phase === 'user-question' ? 'question' : 'waiting'
  if (message.state === CompanionState.THINKING) return message.phase === 'turn-start' ? 'preparing' : message.phase === 'tool-result' ? 'results' : 'thinking'
  if (message.state === CompanionState.WORKING) {
    return validCommandScene(message.toolName, message.bubbleScene) ?? toolBubbleScene(message.toolName)
      ?? ({ searching: 'searching', editing: 'editing', testing: 'testing', commanding: 'commanding' }[message.activity]) ?? 'working'
  }
  if (message.state === CompanionState.IDLE) return message.stage === '已停止' ? 'stopped' : 'idle'
  return undefined
}

function lineFor(message, custom) {
  const group = bubbleGroupOf(message)
  const lines = group ? custom[group] ?? custom[FALLBACK_GROUPS[group]] : undefined
  if (!lines?.length) return message.message
  const rawSeed = Number(message.sourceSeq ?? message.timestamp ?? 0)
  const seed = Number.isFinite(rawSeed) ? Math.abs(Math.trunc(rawSeed)) : 0
  const tool = typeof message.toolName === 'string' && /^[A-Za-z0-9_:.-]{1,80}$/u.test(message.toolName) ? message.toolName : '当前工具'
  return lines[seed % lines.length].replaceAll('{task}', message.task ?? '当前任务').replaceAll('{tool}', tool)
}

export function applyBubbleText(message, custom) {
  const next = { ...message, message: lineFor(message, custom) }
  if (message.kind === CompanionMessageKind.TASKS && Array.isArray(message.tasks)) {
    next.tasks = message.tasks.map(task => ({
      ...task,
      message: lineFor({ ...task, kind: CompanionMessageKind.STATE, timestamp: message.timestamp }, custom),
    }))
  }
  if (message.kind === CompanionMessageKind.PULSE && message.resumeState) {
    next.resumeMessage = lineFor({
      kind: CompanionMessageKind.STATE, state: message.resumeState, activity: message.resumeActivity,
      toolName: message.resumeToolName, bubbleScene: message.resumeBubbleScene, phase: message.resumePhase,
      stage: message.resumeStage, task: message.resumeTask, message: message.resumeMessage,
      sourceSeq: message.sourceSeq, timestamp: message.timestamp,
    }, custom)
  }
  return next
}
