import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', '../client-product/src/**/*.test.ts'],
    setupFiles: ['./src/lib/agent/vitest-setup.ts'],
  },
})
