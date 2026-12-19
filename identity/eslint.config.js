import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist/**", "node_modules/**"] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    files: ["**/scripts/*.js"],
    languageOptions: {
      globals: {
        db: "readonly",
        Mongo: "readonly",
        print: "readonly",
        process: "readonly",
        quit: "readonly",
        TextEncoder: "readonly",
      },
    },
  },
);
