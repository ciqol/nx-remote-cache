import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Local subset of ciqol/code-standards until its shared packages can be installed.
export default defineConfig([
  globalIgnores(['coverage/', 'dist/', 'release/', '**/node_modules/']),
  {
    files: ['**/*.{js,cjs,mjs,ts,cts,mts}'],
    extends: [js.configs.recommended],
    languageOptions: { globals: globals.node },
    rules: {
      curly: ['error', 'all'],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'max-params': ['error', 3],
      'no-else-return': 'error',
      'object-shorthand': ['error', 'properties'],
      'no-alert': 'error',
      'no-caller': 'error',
      'no-debugger': 'error',
      'no-duplicate-imports': ['error', { allowSeparateTypeImports: true }],
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-iterator': 'error',
      'no-proto': 'error',
      'no-self-compare': 'error',
      'no-sequences': 'error',
      'no-throw-literal': 'error',
      'no-unsafe-optional-chaining': ['error', { disallowArithmeticOperators: true }],
      'no-void': 'error',
      'no-with': 'error',
      'prefer-const': 'error',
      'prefer-object-has-own': 'warn',
      'prefer-promise-reject-errors': ['error', { allowEmptyReject: true }],
      'prefer-rest-params': 'error',
      'prefer-spread': 'error',
      radix: ['error', 'as-needed'],
      'valid-typeof': ['error', { requireStringLiterals: true }],
      'no-restricted-exports': ['error', { restrictedNamedExports: ['default', 'then'] }],
      'no-restricted-globals': [
        'error',
        { name: 'isFinite', message: 'Use Number.isFinite instead.' },
        { name: 'isNaN', message: 'Use Number.isNaN instead.' },
        { name: 'process', message: 'Import the required members from node:process.' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'arguments', property: 'callee', message: 'arguments.callee is deprecated.' },
        ...['global', 'self', 'window'].flatMap((object) =>
          ['isFinite', 'isNaN'].map((property) => ({ object, property, message: `Use Number.${property} instead.` })),
        ),
        { property: '__defineGetter__', message: 'Use Object.defineProperty instead.' },
        { property: '__defineSetter__', message: 'Use Object.defineProperty instead.' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Program > FunctionDeclaration[generator=false]',
          message: 'Use const arrow functions for module-private helpers.',
        },
        {
          selector: "CatchClause[param.type='Identifier'][param.name!='cause']",
          message: 'Name caught errors cause.',
        },
        {
          selector: "CallExpression[callee.property.name='catch'] > :matches(ArrowFunctionExpression, FunctionExpression) > Identifier.params[name!='cause']",
          message: 'Name caught errors cause.',
        },
        {
          selector: "CallExpression[callee.object.name='performance'][callee.property.name='clearMarks'][arguments.length=0]",
          message: 'If no argument is passed, all marks are removed.',
        },
        {
          selector: "CallExpression[callee.object.name='performance'][callee.property.name='clearMeasures'][arguments.length=0]",
          message: 'If no argument is passed, all measures are removed.',
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'process', message: 'Use named imports from node:process.' },
            { name: 'node:process', importNames: ['default'], message: 'Import only the required members from node:process.' },
          ],
        },
      ],
    },
  },
  {
    files: ['**/*.{ts,cts,mts}'],
    extends: [tseslint.configs.recommended],
    rules: {
      '@typescript-eslint/consistent-type-definitions': ['error', 'type'],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    files: ['src/**/*.{ts,cts}'],
    ignores: ['src/**/*.spec.ts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
    rules: { '@typescript-eslint/consistent-type-exports': 'error' },
  },
  // These files must use the configuration tools' default-export convention.
  { files: ['**/*.config.{mjs,mts}'], rules: { 'no-restricted-exports': 'off' } },
]);
