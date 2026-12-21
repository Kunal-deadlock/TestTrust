# ESLint config for target-app
module.exports = {
  root: true,
  env: { node: true, es2022: true },
  extends: ['eslint:recommended'],
  parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
  rules: {
    'no-console': 'warn',
    'no-unused-vars': 'warn',
    'no-await-in-loop': 'off',
  },
  ignorePatterns: ['dist/', 'node_modules/', '*.test.ts'],
};
