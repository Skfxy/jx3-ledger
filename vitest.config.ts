import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@main': resolve('src/main'),
      '@shared': resolve('src/shared')
    }
  },
  test: {
    // 只跑主进程逻辑：renderer 当前是占位视图，没有值得断言的行为
    environment: 'node',
    include: ['src/main/**/*.test.ts', 'tests/**/*.test.ts'],
    // 数据库测试各自建独立临时库，串行执行避免临时目录互相干扰
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    restoreMocks: true
  }
})
