import { createApp } from 'vue'
import App from './App.vue'
import './styles/main.css'
import { useDataStore } from '@/composables/useDataStore.js'

// 先拿到首屏业务数据再挂载，图层第一次构建时就是真实数据。
// bootstrap 自带超时与兜底，后端不可用也不会卡在启动页。
await useDataStore().bootstrap()

createApp(App).mount('#app')
