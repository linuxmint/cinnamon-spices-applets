import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: { tsconfigPaths: true },
    test: {
        include: ['src/**/*.test.*'],
        exclude: ['src/_platform/**'],
        setupFiles: ['./src/vitest_mocks.node.ts'],
    },
});
