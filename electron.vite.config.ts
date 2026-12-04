import { copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import type { Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'

// 版本号在构建期注入，避免 app.getVersion() 在非标准启动方式下回退成 Electron 版本
const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf-8')) as { version: string }

/**
 * 迁移脚本是运行时读取的 .sql 文件，必须跟着主进程产物一起进 out/main/migrations。
 * 内联成字符串会让迁移文件不可读，所以选择复制。
 */
function copySqlMigrations(): Plugin {
  return {
    name: 'copy-sql-migrations',
    closeBundle() {
      const source = resolve('src/main/database/migrations')
      const target = resolve('out/main/migrations')
      mkdirSync(target, { recursive: true })
      for (const file of readdirSync(source)) {
        if (file.endsWith('.sql')) copyFileSync(join(source, file), join(target, file))
      }
    }
  }
}

export default defineConfig({
  main: {
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version)
    },
    plugins: [externalizeDepsPlugin(), copySqlMigrations()],
    resolve: {
      alias: {
        '@main': resolve('src/main'),
        '@shared': resolve('src/shared')
      }
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/main/index.ts') },
        // 原生模块必须保持外部引用：打进 bundle 后 .node 会找不到，运行时报动态 require 失败
        external: ['better-sqlite3']
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve('src/shared')
      }
    },
    build: {
      rollupOptions: {
        input: { index: resolve('src/preload/index.ts') }
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer'),
        '@shared': resolve('src/shared')
      }
    },
    plugins: [vue()],
    build: {
      rollupOptions: {
        input: { index: resolve('src/renderer/index.html') }
      }
    }
  }
})
