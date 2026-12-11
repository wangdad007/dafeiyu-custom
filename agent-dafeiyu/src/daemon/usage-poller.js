// Reads Claude subscription usage on a timer and shortly after each turn.
// One query runs at a time; repeated failures back off and limit warnings.

export const USAGE_POLL_MS = 5 * 60 * 1000
export const USAGE_AFTER_TURN_MS = 20 * 1000

/**
 * @param {{
 *   query: () => Promise<object | null>,
 *   enabled: () => boolean,
 *   onUsage: (usage: object) => void,
 *   timings?: { pollMs: number, afterTurnMs: number },
 *   logger?: Console,
 * }} options
 */
export function createUsagePoller({
  query,
  enabled,
  onUsage,
  timings = { pollMs: USAGE_POLL_MS, afterTurnMs: USAGE_AFTER_TURN_MS },
  logger = console,
}) {
  let timer
  let pending = false
  let afterTurnPending = false
  let stopped = false
  let disabled = false
  let consecutiveFailures = 0
  let lastErrorMessage = ''

  const refresh = async () => {
    if (pending || stopped || disabled || !enabled()) return
    pending = true
    try {
      const usage = await query()
      if (usage === null) {
        disabled = true
        clearTimeout(timer)
        return
      }
      consecutiveFailures = 0
      lastErrorMessage = ''
      if (!stopped) onUsage(usage)
    } catch (error) {
      consecutiveFailures += 1
      const message = error?.message ?? String(error)
      if (consecutiveFailures === 1 || message !== lastErrorMessage || consecutiveFailures % 12 === 0) {
        logger.warn?.(`dafeiyu could not read Claude usage: ${message}`)
      }
      lastErrorMessage = message
    } finally {
      pending = false
    }
  }

  const schedule = (delay) => {
    clearTimeout(timer)
    if (stopped || disabled) return
    timer = setTimeout(() => {
      void refresh().finally(() => {
        let nextDelay = timings.pollMs
        if (afterTurnPending) nextDelay = timings.afterTurnMs
        else if (consecutiveFailures > 0) {
          const backoff = Math.min(timings.pollMs * (2 ** Math.min(consecutiveFailures - 1, 4)), 60 * 60 * 1000)
          nextDelay = Math.max(timings.pollMs, backoff)
        }
        afterTurnPending = false
        schedule(nextDelay)
      })
    }, delay)
    timer.unref?.()
  }

  return {
    start: () => schedule(0),
    /**
     * A finished turn changes usage; read it again soon. An in-flight query
     * cannot be scheduled over: let it finish, then use the after-turn delay
     * instead of the regular poll interval.
     */
    afterTurn: () => {
      if (stopped || disabled) return
      if (pending) {
        afterTurnPending = true
        return
      }
      schedule(timings.afterTurnMs)
    },
    stop() {
      stopped = true
      afterTurnPending = false
      clearTimeout(timer)
    },
  }
}
