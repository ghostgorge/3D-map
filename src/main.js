import { createApp } from 'vue'
import './styles/main.css'
import { useAuth } from '@/composables/useAuth.js'

// 先确认登录状态；已登录时拿到首屏业务数据再挂载，图层第一次构建时就是真实数据。
// bootstrap 自带超时与兜底，后端不可用也不会卡在启动页。
const auth = useAuth()
await auth.init()

const path = location.pathname.replace(/\/+$/, '')
if (path === '/admin') {
  // 配置后台：独立页面，不加载三维场景和业务数据流（动态导入，大屏的包里不带后台代码）
  const { default: AdminApp } = await import('./components/admin/AdminApp.vue')
  createApp(AdminApp).mount('#app')
} else if (path === '/m') {
  // 移动端巡查 H5（阶段 7）：独立页面，不加载三维场景；登录后由 MobileApp 自己拉数据
  const { default: MobileApp } = await import('./components/mobile/MobileApp.vue')
  createApp(MobileApp).mount('#app')
} else {
  const [{ default: Root }, { useDataStore }] = await Promise.all([import('./Root.vue'), import('@/composables/useDataStore.js')])
  if (['ready', 'guest'].includes(auth.session.state)) await useDataStore().bootstrap()
  createApp(Root).mount('#app')
}
