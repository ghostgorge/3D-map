import { createApp } from 'vue'
import Root from './Root.vue'
import './styles/main.css'
import { useAuth } from '@/composables/useAuth.js'
import { useDataStore } from '@/composables/useDataStore.js'

// 先确认登录状态；已登录时拿到首屏业务数据再挂载，图层第一次构建时就是真实数据。
// bootstrap 自带超时与兜底，后端不可用也不会卡在启动页。
const auth = useAuth()
await auth.init()
if (['ready', 'guest'].includes(auth.session.state)) await useDataStore().bootstrap()

createApp(Root).mount('#app')
