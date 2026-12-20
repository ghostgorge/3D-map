<script setup>
import { ref } from 'vue'

import Modal from './Modal.vue'
import PasswordForm from './PasswordForm.vue'
import { useAuth } from '@/composables/useAuth.js'

const { session } = useAuth()
const done = ref(false)
const close = () => (session.dialog = null)
</script>

<template>
  <Modal title="修改口令" en="PASSWORD" @close="close()">
    <div v-if="done" class="pw-done">
      口令已修改。
      <button class="pw-ok" @click="close()">好的</button>
    </div>
    <PasswordForm v-else @done="done = true" @cancel="close()" />
  </Modal>
</template>

<style scoped>
.pw-done {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 14px;
  color: var(--green);
}
.pw-ok {
  padding: 6px 18px;
  font: inherit;
  color: var(--txt);
  background: transparent;
  border: 1px solid var(--line);
  cursor: pointer;
}
</style>
