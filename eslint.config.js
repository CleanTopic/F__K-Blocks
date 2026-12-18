// ESLint flat config. Run with `npm run lint`.
//
// Scope: TypeScript (src, root configs), React hooks rules for the renderer, and
// CommonJS scripts under scripts/. Formatting rules are left to Prettier
// (eslint-config-prettier turns off anything that would conflict with it).
//
// Rules are tuned so the existing code base produces few errors. Noisy-but-useful
// rules are kept at "warn" so they can be tightened once the code is clean.
// Type-aware linting (projectService) is intentionally not enabled yet: it is slower
// and needs a tsconfig per project area. Add it later if needed.
import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier/flat';

export default tseslint.config(
  {
    ignores: [
      'node_modules/**',
      'out/**',
      'dist/**',
      'release/**',
      'coverage/**',
      'build/**',
      'resources/**',
      '.claude/**',
      '.taste-skill/**',
      'src/renderer/src/fonts/**',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    // Shared TypeScript settings and rule tuning.
    files: ['**/*.{ts,tsx,js,mjs,cjs}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      // Existing code uses `any` in a few places; keep visible but non-blocking.
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-empty-object-type': 'warn',
      '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
    },
  },

  {
    // Renderer (React) code: hooks rules.
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.flat.recommended.rules,
      // React Compiler heuristic in eslint-plugin-react-hooks v7: flags some valid
      // "sync state from props/effects" patterns. Warn until the code is reviewed.
      'react-hooks/set-state-in-effect': 'warn',
    },
  },

  {
    // CommonJS helper scripts (smoke tests, Electron-only checks).
    // `require()` is the intended module system here, so that rule does not apply.
    files: ['scripts/**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  // Must stay last: disables rules that would fight with Prettier.
  prettier,
);
