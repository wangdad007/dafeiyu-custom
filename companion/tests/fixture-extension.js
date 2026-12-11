import { createCompanionExtension as actual, petGate } from '../src/index.js'
export { petGate }
export const instances = []
export function createCompanionExtension(options) {
  let time = Date.now()
  const trace = { captures: 0, models: 0, permissions: 0 }
  const metadata = { eligible: true, permission: true, identity: '999:888', reason: 'ready' }
  const extension = actual({
    ...options, now: () => time,
    capture: {
      status: async () => ({ ...metadata }),
      authorize: async () => { trace.permissions++; return { ...metadata } },
      capture: async () => { trace.captures++; return { ...metadata, image: 'PRIVATE_FIXTURE_IMAGE', signature: Buffer.alloc(576, 100) } },
    },
    vision: {
      assertReady() {},
      decide: async () => { trace.models++; return { speak: true, text: '主人，忙完这一小段，也放松一下肩膀哦。', summary: '电脑工作' } },
    },
  })
  instances.push({ ...extension, trace, advance: (ms) => { time += ms } })
  return extension
}
