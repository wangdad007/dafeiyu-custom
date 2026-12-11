// Screen awareness stays opt-in. Rendering or refreshing only reads metadata.
let companionState
let companionVerified = false
let companionLoaded = false
let companionDirty = false
let companionAction = false
let companionReading = false
const companionFields = ['address', 'persona', 'interval', 'cooldown', 'limit', 'exclusions']
function companionControls() {
  const unavailable = !companionState
  const busy = unavailable || !companionVerified || companionAction
  $('companion-start').hidden = companionState?.running === true
  $('companion-stop').hidden = companionVerified && companionState?.running !== true
  $('companion-stop').textContent = companionVerified ? '暂停观察' : '尝试暂停观察'
  $('companion-start').disabled = busy || companionDirty || !companionState?.compatibility.ok || companionState?.permission !== true
  // Stop remains available during every other action, including model work.
  $('companion-stop').disabled = false
  $('companion-preview').disabled = busy
  $('companion-permission').disabled = busy || companionState?.permission === true
  $('companion-save').disabled = busy || !companionDirty
  for (const id of companionFields) $(`companion-${id}`).disabled = busy
}
function renderCompanion(data) {
  companionState = data
  companionVerified = true
  $('companion-retry').hidden = true
  $('companion-state').textContent = data.running ? data.inFlight ? '正在观察' : '陪伴已开启' : '观察已停止'
  $('companion-reason').textContent = data.message
  $('companion-model').textContent = `${data.model.entry} → ${data.model.mapped} · 轻度 / ${data.model.effort}`
  $('companion-compatibility').textContent = data.compatibility.ok ? '合成图片识别通过，接口接受 low 参数' : '尚未通过验证或网关配置已变化；不会自动换模型'
  $('companion-permission-state').textContent = data.permission === true ? '已获授权；仍需手动开始' : data.permission === false ? '尚未授权' : '无法读取，请检查采集程序'
  $('companion-usage').textContent = `过去一小时已调用 ${data.callsLastHour} / ${data.config.hourlyLimit} 次 · 本次运行已显示 ${data.counters.bubbles} 条陪伴气泡`
  // Polling must never overwrite a draft or rebuild these controls/listeners.
  if (!companionLoaded) {
    const config = data.config
    $('companion-address').value = config.address
    $('companion-persona').value = config.persona
    $('companion-interval').value = config.intervalSeconds
    $('companion-cooldown').value = config.cooldownSeconds
    $('companion-limit').value = config.hourlyLimit
    $('companion-exclusions').value = config.excludeApps.filter((id) => !data.requiredExclusions.includes(id)).join('\n')
    companionLoaded = true
  }
  companionControls()
}
async function refreshCompanion() {
  if (companionReading || companionAction) return
  companionReading = true
  try {
    renderCompanion(await api('/companion/status', undefined, AbortSignal.timeout(15000)))
  } catch {
    companionVerified = false
    $('companion-retry').hidden = false
    if (companionState) {
      $('companion-state').textContent = '陪伴状态暂时无法确认'
      $('companion-reason').textContent = '无法读取最新状态，观察可能仍在进行。请重新读取或尝试暂停；如仍无法连接，可在终端运行 dafeiyu stop 关闭桌宠。'
    } else {
      $('companion-state').textContent = '陪伴状态暂时无法确认'
      $('companion-reason').textContent = '无法读取陪伴状态，观察可能仍在进行。请尝试暂停或重新读取；仍无法连接时，可在终端运行 dafeiyu stop 关闭桌宠。'
    }
    companionControls()
  } finally { companionReading = false }
}
async function companionDo(action, message) {
  if (companionAction) return
  companionAction = true
  $('companion-error').hidden = true
  companionControls()
  let rendered = false
  try {
    const result = await action()
    if (result?.config) {
      renderCompanion(result)
      rendered = true
    }
    if (message) toast(message)
  } catch (error) {
    rendered = false
    $('companion-error').textContent = error.message
    $('companion-error').hidden = false
  } finally {
    companionAction = false
    companionControls()
    if (!rendered) void refreshCompanion()
  }
}
for (const id of companionFields) {
  $(`companion-${id}`).addEventListener('input', () => {
    companionDirty = true
    $('companion-dirty').textContent = '有未保存的改动；保存后需手动开始观察。'
    companionControls()
  })
}
$('companion-retry').addEventListener('click', () => refreshCompanion())
$('companion-start').addEventListener('click', () => companionDo(() => api('/companion/start', { confirm: true })))
$('companion-stop').addEventListener('click', async () => {
  // Deliberately independent of the other button's lock: Pause must win a race.
  try { renderCompanion(await api('/companion/stop', {})) } catch (error) {
    $('companion-error').textContent = error.message; $('companion-error').hidden = false
  }
})
$('companion-permission').addEventListener('click', () => companionDo(() => api('/companion/permission', { confirm: true }), '授权不会自动开启观察'))
$('companion-preview').addEventListener('click', () => companionDo(() => api('/companion/preview', {}), '已请求显示示例气泡；没有截图或调用模型'))
$('companion-form').addEventListener('submit', (event) => {
  event.preventDefault()
  if (!$('companion-form').reportValidity()) return
  const patch = {
    address: $('companion-address').value.trim(), persona: $('companion-persona').value.trim(),
    intervalSeconds: Number($('companion-interval').value), cooldownSeconds: Number($('companion-cooldown').value), hourlyLimit: Number($('companion-limit').value),
    excludeApps: $('companion-exclusions').value.split(/\r?\n/u).map((v) => v.trim()).filter(Boolean),
  }
  companionDo(async () => {
    const data = await api('/companion/config', { patch })
    companionLoaded = false
    companionDirty = false
    $('companion-dirty').textContent = '已保存。观察保持停止；准备好后再手动开始。'
    return data
  }, '陪伴设置已保存，观察保持停止')
})
