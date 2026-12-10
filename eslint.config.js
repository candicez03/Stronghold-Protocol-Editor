// ESLint：只开「几乎一定是错」的规则（没定义的变量、没用到的变量、写错的比较……），不管代码风格。
// 浏览器代码（src/ui）在 Chrome 里跑，测试只点到一部分：拼错的变量名靠这里拦下。
import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/**', 'release/**', 'dist/**', 'test/fixtures/**'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.node } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  // 浏览器里跑的：界面、朋友建议页、Electron 的 preload
  { files: ['src/ui/**/*.js', 'src/guest/**/*.js'], languageOptions: { globals: { ...globals.browser } } },
  { files: ['electron/preload.cjs'], languageOptions: { sourceType: 'commonjs', globals: { ...globals.node, ...globals.browser } } },
  // 测试里 page.evaluate / waitForFunction 的回调在浏览器里跑
  { files: ['test/**/*.mjs', 'scripts/room-flow.mjs'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
];
