import js from '@eslint/js'
import pluginVue from 'eslint-plugin-vue'
import prettier from 'eslint-config-prettier'
import globals from 'globals'

export default [
  { ignores: ['dist/**', 'node_modules/**'] },
  js.configs.recommended,
  ...pluginVue.configs['flat/recommended'],
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser },
    },
    rules: {
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      // 组件名沿用现有约定（DetailCard / TopBar 等单词组合已足够清晰）
      'vue/multi-word-component-names': 'off',
      // <primitive :object> 和 Tres 自定义元素不是 HTML
      'vue/no-reserved-component-names': 'off',
    },
  },
  {
    files: ['*.config.js', 'tests/**', 'scripts/**'],
    languageOptions: { globals: { ...globals.node } },
  },
  // 格式交给 Prettier，关闭所有与之冲突的风格规则
  prettier,
]
