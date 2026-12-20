<script setup>
/** 通用弹窗外壳：遮罩 + 标题栏，Esc / 点遮罩关闭 */
import { onMounted, onUnmounted } from 'vue'

defineProps({ title: String, en: String, width: { type: String, default: '420px' } })
const emit = defineEmits(['close'])

const onKey = (e) => e.key === 'Escape' && emit('close')
onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="modal-mask" @mousedown.self="emit('close')">
    <section class="modal" :style="{ width }" role="dialog" :aria-label="title">
      <div class="panel-title">
        {{ title }}<span v-if="en" class="en">{{ en }}</span>
        <button class="modal-x" title="关闭" @click="emit('close')">×</button>
      </div>
      <div class="modal-body"><slot /></div>
    </section>
  </div>
</template>

<style scoped>
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 180;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(1, 6, 12, 0.6);
  backdrop-filter: blur(3px);
  font-family: var(--hud-font);
  color: var(--txt);
  pointer-events: auto;
}
.modal {
  max-width: 100%;
  max-height: calc(100vh - 40px);
  display: flex;
  flex-direction: column;
  padding: 14px 18px 18px;
  background: var(--panel-solid);
  border: 1px solid var(--line);
  box-shadow: 0 0 40px rgba(0, 229, 255, 0.1);
}
.modal .panel-title {
  position: relative;
  flex: none;
  padding-right: 30px;
}
.modal-x {
  position: absolute;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  font-size: 20px;
  line-height: 1;
  color: var(--txt-dim);
  background: none;
  border: 0;
  cursor: pointer;
}
.modal-x:hover {
  color: var(--cy);
}
.modal-body {
  margin-top: 12px;
  overflow: auto;
  min-height: 0;
}
</style>
