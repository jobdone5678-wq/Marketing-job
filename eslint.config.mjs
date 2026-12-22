import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Supabase row payloads and JSON facts are dynamically shaped; keep `any`
  // visible as a warning instead of failing the whole lint run on legacy rows.
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  // Contract tests load route modules by assigning CommonJS-style module exports.
  {
    files: ["tests/**/*.mjs"],
    rules: {
      "@next/next/no-assign-module-variable": "off",
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-e2e/**",
    "test-results/**",
    "playwright-report/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "extension/**",
    "design-system/**",
  ]),
]);

export default eslintConfig;
