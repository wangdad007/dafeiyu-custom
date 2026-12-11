// Only these fixed codes may reach daemon logs or API responses.
export const REASONS = Object.freeze({
  stopped: '尚未开启观察；重启后也会保持停止。',
  ready: '正在等待下一次检查。',
  checking: '正在检查前台窗口。',
  thinking: '正在请 Luna 判断是否需要搭话。',
  agent_busy: '编程工具正在工作、等待确认或显示错误，暂不打扰。',
  pet_busy: '桌宠正在显示提醒或与你互动，稍后再检查。',
  hidden: '气泡已隐藏，暂不观察。',
  docked: '桌宠正停靠在屏幕边缘，暂不打扰。',
  no_provider: '桌宠尚未处于可显示普通气泡的闲时状态。',
  cooldown: '发言冷却中，暂不发送图片。',
  hour_cap: '已达到每小时调用上限，等待额度窗口恢复。',
  unchanged: '画面没有明显变化，不重复发送。',
  empty: '未取得可用画面，本次跳过。',
  silent: '本次选择安静陪伴。',
  spoke: '已显示一条陪伴气泡。',
  stale: '窗口或状态已改变，已丢弃过期结果。',
  permission: '尚未获得屏幕录制权限，请先授权。',
  session: '屏幕已锁定、会话不可用或状态无法确认，暂停观察。',
  away: '电脑已超过 5 分钟没有输入活动，暂停观察。',
  excluded: '前台应用在隐私排除名单中，本次跳过。',
  no_window: '没有合适的前台窗口；不会改为截取整个屏幕。',
  capture_failed: '前台窗口采集失败，本次跳过。',
  helper_unavailable: '屏幕采集程序不可用，观察已停止。',
  gateway_config: '网关或 Haiku → gpt-6-luna 映射发生变化，观察已停止。',
  credential: '已配置的网关凭据不可用，观察已停止。',
  unverified: 'Luna 图片 / low 参数兼容性尚未验证通过，无法开始。',
  model_rejected: '网关拒绝了 Luna 图片 / low 请求，观察已停止；未切换模型或重试。',
  model_timeout: '模型请求超时；未停止时等待下个周期再试，连续失败将自动停止，不立即重试。',
  model_failed: '模型接口返回错误；未停止时等待下个周期再试，连续失败将自动停止，不立即重试。',
  model_output: '模型未返回有效的简短决定；未停止时等待下个周期再试，连续失败将自动停止。',
  invalid_config: '设置无效，请检查数值范围和应用标识。',
  config_io: '陪伴设置无法安全保存；原桌宠设置未改动。',
  preview_busy: '桌宠或编程工具忙碌中，请在空闲时预览。',
  internal: '陪伴模块遇到错误，已停止观察。',
})
export class CompanionError extends Error {
  constructor(code, status = 409) {
    const safe = Object.hasOwn(REASONS, code) ? code : 'internal'
    super(REASONS[safe])
    this.name = 'CompanionError'
    this.code = safe
    this.status = status
  }
}
export const safeCode = (error) => error instanceof CompanionError ? error.code : 'internal'
export const fail = (code, status) => { throw new CompanionError(code, status) }
