import js from '@eslint/js'
import stylex from '@stylexjs/eslint-plugin'
import react from 'eslint-plugin-react'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['**/dist', 'apps/worker', 'apps/backend/migrations', '**/*.mjs'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      globals: globals.node,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: ['apps/frontend/src/**/*.{ts,tsx}'],
    extends: [
      react.configs.flat.recommended,
      react.configs.flat['jsx-runtime'],
      reactHooks.configs.flat.recommended,
    ],
    languageOptions: { globals: globals.browser },
    settings: { react: { version: '19' } },
    plugins: { '@stylexjs': stylex },
    rules: {
      // TanStack Router's control flow is thrown: redirect() and notFound().
      '@typescript-eslint/only-throw-error': [
        'error',
        {
          allow: [
            { from: 'package', package: '@tanstack/router-core', name: 'Redirect' },
            { from: 'package', package: '@tanstack/router-core', name: 'NotFoundError' },
          ],
        },
      ],
      '@stylexjs/valid-styles': 'error',
      '@stylexjs/valid-shorthands': 'error',
      '@stylexjs/no-unused': 'error',
      '@stylexjs/no-legacy-contextual-styles': 'error',
      '@stylexjs/no-lookahead-selectors': 'error',
      '@stylexjs/no-conflicting-props': 'error',
      '@stylexjs/enforce-extension': 'error',
      // Every style is StyleX. MapLibre's own stylesheet is for elements that StyleX
      // can't reach, and src/stylex.css is the empty file the build adds to.
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['*.css', '!maplibre-gl/dist/maplibre-gl.css', '!./stylex.css'],
              message: 'Use StyleX.',
            },
          ],
        },
      ],
      'react/forbid-dom-props': ['error', { forbid: ['style', 'className'] }],
      'react/forbid-component-props': ['error', { forbid: ['style', 'className'] }],
    },
  },
)
