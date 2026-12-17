/**
 * 营造 · 实时施工事件订阅（渲染层）
 * 订阅主进程 construction-begin / construction-op / construction-done，
 * 把 AI 工具产出的增量 op 流转交给营造页面，画布随产出实时生长。
 */
import { onBeforeUnmount } from 'vue'
import { electronService } from '@/services/electron'

export function useConstructionStream({ onBegin, onOp, onDone } = {}) {
  const offs = []

  offs.push(electronService.listen('construction-begin', (event) => {
    onBegin?.(event.payload || {})
  }))

  offs.push(electronService.listen('construction-op', (event) => {
    onOp?.(event.payload || {})
  }))

  offs.push(electronService.listen('construction-done', (event) => {
    onDone?.(event.payload || {})
  }))

  const stop = () => {
    for (const off of offs) {
      try { off?.() } catch (_e) { /* ignore */ }
    }
    offs.length = 0
  }

  onBeforeUnmount(stop)
  return { stop }
}
