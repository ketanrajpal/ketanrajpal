import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import perfectionist from "eslint-plugin-perfectionist";
import { defineConfig, globalIgnores } from "eslint/config";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "apps/**",
    "test/**",
    ".nx/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "types/**/*.ts",
  ]),
  perfectionist.configs["recommended-natural"],
]);

export default eslintConfig;
