import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
	{
		ignores: [
			"dist",
			"node_modules",
			"coverage",
			"public/src/wasm",
			"public/src/multi/messages.ts",
		],
	},

	{
		files: ["**/*.{js,mjs,cjs,ts}"],
		extends: [js.configs.recommended],
		languageOptions: {
			ecmaVersion: "latest",
			sourceType: "module",
			globals: {
				...globals.browser,
				...globals.node,
			},
		},
	},

	...tseslint.configs.recommended,

	{
		files: ["**/*.ts"],
		rules: {
			"@typescript-eslint/no-unused-vars": [
				"error",
				{
					argsIgnorePattern: "^_",
					varsIgnorePattern: "^_",
					caughtErrorsIgnorePattern: "^_",
				},
			],

			"@typescript-eslint/no-explicit-any": "warn",

			"@typescript-eslint/consistent-type-imports": [
				"error",
				{
					prefer: "type-imports",
				},
			],

			"@typescript-eslint/consistent-type-definitions": ["error", "interface"],
		},
	},
]);
