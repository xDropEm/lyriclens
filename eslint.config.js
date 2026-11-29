import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/target/**", "apps/desktop/src-tauri/gen/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
    },
  },
  // Type-aware promise checks for app code: every promise is awaited, returned, caught or
  // explicitly voided, and none is passed where a void callback is expected.
  {
    files: [
      "packages/core/src/**/*.ts",
      "apps/desktop/src/**/*.{ts,tsx}",
      "apps/extension/src/**/*.ts",
    ],
    ignores: ["**/*.test.ts"],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],
    },
  },
  {
    files: ["apps/desktop/src/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    files: [
      "**/*.config.{js,ts}",
      "apps/desktop/scripts/**/*.ts",
      "apps/extension/build.ts",
      "apps/extension/scripts/**/*.ts",
    ],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["apps/extension/src/**/*.ts"],
    languageOptions: { globals: { ...globals.browser, ...globals.webextensions } },
  },
);
