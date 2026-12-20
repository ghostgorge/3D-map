<script setup>
/** 修改口令表单。forced = 首次登录强制修改（不能取消）。规则与服务端一致（src/data/roles.js checkPolicy） */
import { computed, reactive, ref } from 'vue'

import { useAuth } from '@/composables/useAuth.js'
import { checkPolicy } from '@/data/roles.js'

const props = defineProps({ forced: { type: Boolean, default: false } })
const emit = defineEmits(['done', 'cancel'])

const { session, changePassword } = useAuth()
const f = reactive({ old: '', next: '', confirm: '' })
const busy = ref(false)
const error = ref('')

const hint = computed(() => {
  if (!f.next) return ''
  return checkPolicy(f.next, session.user?.username) ?? (f.confirm && f.confirm !== f.next ? '两次输入不一致' : '')
})

async function submit() {
  error.value = ''
  const bad = checkPolicy(f.next, session.user?.username) ?? (f.next !== f.confirm ? '两次输入不一致' : null)
  if (!f.old) return (error.value = props.forced ? '请输入当前（初始）口令' : '请输入原口令')
  if (bad) return (error.value = bad)
  busy.value = true
  try {
    await changePassword(f.old, f.next)
    emit('done')
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="pw-form" @submit.prevent="submit()">
    <label>
      <span>{{ forced ? '当前口令（管理员给你的初始口令）' : '原口令' }}</span>
      <input v-model="f.old" name="old-password" type="password" autocomplete="current-password" />
    </label>
    <label>
      <span>新口令 <i>至少 8 位，包含字母和数字</i></span>
      <input v-model="f.next" name="new-password" type="password" autocomplete="new-password" />
    </label>
    <label>
      <span>再次输入新口令</span>
      <input v-model="f.confirm" name="confirm-password" type="password" autocomplete="new-password" />
    </label>
    <div v-if="hint && !error" class="pw-hint">{{ hint }}</div>
    <div v-if="error" class="pw-error">{{ error }}</div>
    <div class="pw-btns">
      <button class="pw-btn" type="submit" :disabled="busy">{{ busy ? '提交中…' : '确认修改' }}</button>
      <button v-if="!forced" class="pw-btn ghost" type="button" :disabled="busy" @click="emit('cancel')">取消</button>
    </div>
    <p class="pw-note">修改后，你在其他设备上的登录会自动失效。</p>
  </form>
</template>

<style scoped>
.pw-form label {
  display: block;
  margin-bottom: 12px;
}
.pw-form label span {
  display: block;
  font-size: 12px;
  color: var(--txt-dim);
  margin-bottom: 6px;
}
.pw-form label i {
  font-style: normal;
  opacity: 0.7;
  margin-left: 6px;
}
.pw-form input {
  width: 100%;
  padding: 9px 11px;
  font: inherit;
  font-size: 14px;
  color: var(--txt-key);
  background: rgba(0, 20, 36, 0.8);
  border: 1px solid var(--line);
  outline: none;
}
.pw-form input:focus {
  border-color: var(--cy);
}
.pw-hint {
  font-size: 12px;
  color: var(--gold);
  margin-bottom: 8px;
}
.pw-error {
  margin-bottom: 8px;
  padding: 8px 10px;
  font-size: 13px;
  color: var(--red);
  background: rgba(255, 92, 122, 0.08);
  border-left: 2px solid var(--red);
}
.pw-btns {
  display: flex;
  gap: 10px;
}
.pw-btn {
  flex: 1;
  padding: 9px;
  font: inherit;
  font-size: 14px;
  letter-spacing: 0.1em;
  color: #001018;
  background: linear-gradient(180deg, #4ff0ff, #00b8d4);
  border: 0;
  cursor: pointer;
}
.pw-btn.ghost {
  color: var(--txt);
  background: transparent;
  border: 1px solid var(--line);
}
.pw-btn:disabled {
  opacity: 0.6;
}
.pw-note {
  margin-top: 10px;
  font-size: 11px;
  color: var(--txt-dim);
}
</style>
