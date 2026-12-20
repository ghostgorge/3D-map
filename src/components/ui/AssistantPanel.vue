<script setup>
/**
 * AI 城市助手面板（阶段 5）。浮在场景右上方，不挤占左右侧栏和底部详情卡。
 * 在线模式由服务端转发 Claude API（tool use）；没配 Key 或 mock 模式时为离线指令解析。
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useAssistant } from '@/composables/useAssistant.js'

const { ui, closePanel, send, newConversation } = useAssistant()
const listEl = ref(null)
const inputEl = ref(null)

const TOOL_LABEL = { fly_to: '镜头', set_layers: '图层', query_alarms: '查告警', generate_brief: '简报' }
const modeText = computed(() => {
  const s = ui.status
  if (!s) return '连接中'
  if (!s.enabled) return '未启用'
  return s.mode === 'claude' ? 'Claude' : '离线模式'
})
const disabled = computed(() => ui.status && !ui.status.enabled)

watch(
  () => [ui.messages.length, ui.busy],
  async () => {
    await nextTick()
    if (listEl.value) listEl.value.scrollTop = listEl.value.scrollHeight
  },
)
watch(
  () => ui.open,
  async (open) => {
    if (!open) return
    await nextTick()
    inputEl.value?.focus()
  },
  { immediate: true },
)

function onKey(e) {
  // 输入法组字时回车是确认候选词，不发送
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    send()
  }
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    /* 非安全上下文没有剪贴板权限，忽略 */
  }
}
</script>

<template>
  <section class="panel ai-panel" data-testid="assistant-panel">
    <div class="panel-title">
      AI 城市助手
      <span class="ai-mode" :class="ui.status?.mode">{{ modeText }}</span>
      <button class="ai-x ai-new" title="清空并开始新对话" :disabled="ui.busy" @click="newConversation()">新对话</button>
      <button class="ai-x" title="关闭" @click="closePanel()">✕</button>
    </div>

    <div ref="listEl" class="ai-list">
      <div v-if="!ui.messages.length" class="ai-empty">
        <p v-if="disabled">{{ ui.status.error || '本平台未启用 AI 助手' }}</p>
        <template v-else>
          <p>可以让我操作大屏、查告警、写简报，例如：</p>
          <button v-for="q in ui.status?.suggestions ?? []" :key="q" class="ai-chip" :disabled="ui.busy" @click="send(q)">{{ q }}</button>
          <p v-if="ui.status?.mode === 'offline'" class="ai-hint">未配置 Claude API Key，当前只识别常用指令。</p>
        </template>
      </div>

      <div v-for="m in ui.messages" :key="m.id" class="ai-msg" :class="[m.role, { brief: m.brief }]">
        <div class="ai-bubble">{{ m.text }}</div>
        <div v-if="m.role === 'assistant' && (m.tools?.length || m.brief)" class="ai-meta">
          <span v-for="(t, i) in m.tools" :key="i" class="ai-tool" :class="{ fail: !t.ok }">{{ TOOL_LABEL[t.name] ?? t.name }}</span>
          <button v-if="m.brief" class="ai-copy" @click="copy(m.text)">复制简报</button>
        </div>
      </div>
      <div v-if="ui.busy" class="ai-msg assistant"><div class="ai-bubble ai-typing"><i /><i /><i /></div></div>
    </div>

    <form class="ai-input" @submit.prevent="send()">
      <textarea
        ref="inputEl"
        v-model="ui.input"
        rows="2"
        maxlength="500"
        :disabled="disabled"
        placeholder="例如：去南部先进制造区，只看环境和事件处置"
        @keydown="onKey"
      />
      <button type="submit" class="tool-btn" :disabled="ui.busy || disabled || !ui.input.trim()">发送</button>
    </form>
  </section>
</template>

<style scoped>
.ai-panel {
  position: absolute;
  top: 92px;
  right: 366px;
  width: 372px;
  max-height: min(560px, calc(100% - 420px));
  min-height: 300px;
  display: flex;
  flex-direction: column;
  background: var(--panel-solid);
  border-color: var(--line);
  box-shadow: 0 0 40px rgba(0, 120, 200, 0.3);
  z-index: 30;
  animation: aiIn 0.26s cubic-bezier(0.22, 1, 0.36, 1);
}
@keyframes aiIn {
  from {
    opacity: 0;
    transform: translateY(-12px);
  }
}
.panel-title {
  margin-bottom: 8px;
}
.ai-mode {
  font-size: 10px;
  letter-spacing: 0.08em;
  padding: 1px 6px;
  border: 1px solid var(--line-soft);
  color: var(--txt-dim);
}
.ai-mode.claude {
  color: var(--green);
  border-color: rgba(57, 240, 195, 0.4);
}
.ai-mode.offline {
  color: var(--gold);
  border-color: rgba(255, 211, 92, 0.4);
}
.ai-x {
  background: none;
  border: none;
  color: var(--txt-dim);
  cursor: pointer;
  font-size: 13px;
  padding: 0 2px;
}
.ai-x:first-of-type {
  margin-left: auto;
}
.ai-new {
  font-size: 11px;
  letter-spacing: 0.06em;
}
.ai-x:hover {
  color: #fff;
}
.ai-list {
  flex: 1;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--cy-dim) transparent;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-right: 2px;
  min-height: 0;
}
.ai-empty p {
  font-size: 12px;
  color: var(--txt-dim);
  margin: 4px 0 8px;
}
.ai-empty .ai-hint {
  margin-top: 10px;
  color: rgba(255, 211, 92, 0.8);
}
.ai-chip {
  display: block;
  width: 100%;
  text-align: left;
  margin-bottom: 6px;
  padding: 6px 10px;
  background: rgba(0, 70, 115, 0.24);
  border: 1px solid var(--line-soft);
  color: var(--txt);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.ai-chip:hover {
  border-color: var(--cy);
  color: #fff;
}
.ai-msg {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.ai-msg.user {
  align-items: flex-end;
}
.ai-bubble {
  max-width: 92%;
  padding: 7px 10px;
  font-size: 12.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  background: rgba(0, 70, 115, 0.3);
  border: 1px solid var(--line-soft);
}
.ai-msg.user .ai-bubble {
  background: rgba(0, 160, 230, 0.26);
  border-color: var(--cy-dim);
  color: #fff;
}
.ai-msg.brief .ai-bubble {
  max-width: 100%;
  border-left: 2px solid var(--cy);
}
.ai-msg.error .ai-bubble {
  color: var(--red);
  border-color: rgba(255, 92, 122, 0.4);
}
.ai-msg.note .ai-bubble {
  background: none;
  border: none;
  color: var(--txt-dim);
  font-size: 11px;
  padding: 0;
}
.ai-meta {
  display: flex;
  gap: 4px;
  margin-top: 3px;
  align-items: center;
}
.ai-tool {
  font-size: 10px;
  color: var(--cy);
  border: 1px solid var(--line-soft);
  padding: 0 5px;
}
.ai-tool.fail {
  color: var(--txt-dim);
  text-decoration: line-through;
}
.ai-copy {
  margin-left: 4px;
  background: none;
  border: none;
  color: var(--cy);
  font: inherit;
  font-size: 10.5px;
  cursor: pointer;
}
.ai-typing {
  display: flex;
  gap: 4px;
}
.ai-typing i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--cy);
  animation: aiDot 1s infinite ease-in-out;
}
.ai-typing i:nth-child(2) {
  animation-delay: 0.15s;
}
.ai-typing i:nth-child(3) {
  animation-delay: 0.3s;
}
@keyframes aiDot {
  0%,
  100% {
    opacity: 0.25;
  }
  50% {
    opacity: 1;
  }
}
.ai-input {
  display: flex;
  gap: 6px;
  margin-top: 10px;
  align-items: stretch;
}
.ai-input textarea {
  flex: 1;
  resize: none;
  background: rgba(0, 20, 36, 0.7);
  border: 1px solid var(--line-soft);
  color: var(--txt);
  font: inherit;
  font-size: 12.5px;
  padding: 6px 8px;
  outline: none;
}
.ai-input textarea:focus {
  border-color: var(--cy);
}
.ai-input .tool-btn:disabled {
  opacity: 0.45;
  cursor: default;
}
</style>
