import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import * as ElementPlusIconsVue from '@element-plus/icons-vue'

import 'element-plus/dist/index.css'
import '@renderer/styles/index.css'

import App from '@renderer/App.vue'
import router from '@renderer/router'

const app = createApp(App)

/**
 * 全局错误兜底：任何没被 catch 的异常都送主进程落盘。
 * 界面上不一定报错，但用户能拿到文件、开发者能看到现场——这比"点了没反应"好得多。
 */
function reportError(scope: string, error: unknown, extra?: Record<string, unknown>): void {
  const message = error instanceof Error ? error.message : String(error)
  const stack = error instanceof Error ? error.stack : undefined
  void window.electronAPI?.log
    .report({ scope, message, stack, extra })
    .catch((reportFailure) => console.error('[log] 上报失败', reportFailure))
}

app.config.errorHandler = (error, _instance, info) => {
  console.error('[vue]', error)
  reportError('vue', error, { info })
}

window.addEventListener('error', (event) => {
  reportError('window', event.error ?? event.message)
})

window.addEventListener('unhandledrejection', (event) => {
  reportError('promise', event.reason)
})

// 图标全局注册：后续页面直接用 <el-icon><Document /></el-icon>
for (const [name, component] of Object.entries(ElementPlusIconsVue)) {
  app.component(name, component)
}

app.use(createPinia())
app.use(router)
app.use(ElementPlus, { locale: zhCn })

app.mount('#app')
