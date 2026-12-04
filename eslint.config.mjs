import gts from 'gts';

export default [
  {
    ignores: [
      '.isolated/**',
      '.harnessless/**',
      'build/**',
      'dist/**',
      'dist-renderer/**',
      'release/**',
      'src/renderer/dist/**',
      'src/renderer/public/claude-grammars/**',
      'src/renderer/src/components/v4/assets/claude-highlight.worker.js',
      'node_modules/**',
    ],
  },
  ...gts,
  {
    files: ['src/renderer/src/**/*.{ts,tsx}', 'src/renderer/vite.config.ts'],
    languageOptions: {
      parserOptions: {
        project: './tsconfig.renderer.json',
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['src/**/*.ts', 'verify/**/*.ts'],
    ignores: ['src/renderer/**'],
    rules: {
      '@typescript-eslint/no-floating-promises': [
        'error',
        {
          allowForKnownSafeCalls: [
            {
              from: 'package',
              package: 'node:test',
              name: [
                'describe',
                'it',
                'test',
                'before',
                'after',
                'beforeEach',
                'afterEach',
              ],
            },
          ],
        },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      'n/no-unsupported-features/node-builtins': 'off',
    },
  },
];
