import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import prettier from 'eslint-config-prettier';

export default defineConfig([
  globalIgnores([
    'out/**',
    'release/**',
    'dist/**',
    'node_modules/**',
    '.kilo/**',
    'coverage/**',
    // Screenshot tooling: a Python venv that ships its own bundled JavaScript.
    // It is not our source, it is not in either tsconfig, and linting it buries
    // real findings under thousands of vendored errors.
    '.venv-playwright/**',
    // Config files are plain JS/ESM and are not members of either tsconfig
    // project, so type-aware rules cannot resolve types for them.
    '*.config.js',
  ]),

  js.configs.recommended,

  // Type-aware linting for the two real TS projects only.
  {
    files: ['src/**/*.{ts,tsx}', 'electron/**/*.ts', '*.config.ts'],
    extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true, allowBoolean: true },
      ],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },

  // ---------------------------------------------------------------------------
  // Layering rule (plan §2): src/core/** is PURE TypeScript.
  // No audio, no DOM, no Electron, no I/O, no imports reaching outward into
  // sibling layers. Enforced mechanically, not by convention, because agents
  // working on the UI later will not know the rule.
  // ---------------------------------------------------------------------------
  {
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'tone', message: 'core/ must stay pure: no audio libraries.' },
            { name: 'electron', message: 'core/ must stay pure: no Electron.' },
            { name: 'react', message: 'core/ must stay pure: no UI framework.' },
            { name: 'react-dom', message: 'core/ must stay pure: no UI framework.' },
            { name: 'framer-motion', message: 'core/ must stay pure: no UI framework.' },
            { name: 'zustand', message: 'core/ must stay pure: no app state store.' },
            { name: 'node:fs', message: 'core/ must stay pure: no I/O.' },
            { name: 'node:path', message: 'core/ must stay pure: no I/O.' },
            { name: 'fs', message: 'core/ must stay pure: no I/O.' },
            { name: 'path', message: 'core/ must stay pure: no I/O.' },
          ],
          patterns: [
            {
              group: ['@/midi/*', '@/audio/*', '@/ui/*', '@/game/*', '@/data/*'],
              message: 'core/ must not import from sibling layers.',
            },
            {
              group: ['../midi/*', '../audio/*', '../ui/*', '../game/*', '../data/*', '../../*'],
              message: 'core/ must not import outward past src/core.',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'window', message: 'core/ must stay pure: no DOM.' },
        { name: 'document', message: 'core/ must stay pure: no DOM.' },
        { name: 'navigator', message: 'core/ must stay pure: no DOM.' },
        { name: 'performance', message: 'core/ must stay pure: pass timestamps in explicitly.' },
      ],
    },
  },

  // Renderer / React
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },

  // Electron main / preload
  {
    files: ['electron/**/*.ts', '*.config.ts'],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      'no-console': 'off',
    },
  },

  // Tests
  {
    files: ['src/**/*.{test,spec}.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      'no-restricted-globals': 'off',
    },
  },

  prettier,
]);
