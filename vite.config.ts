import { gates } from "@tinkered/cli/config";
import { defineConfig } from "vite-plus";

// The lint that tinker check runs (vp lint): Tinker's rules, and its gates on the app code.
export default defineConfig({
  lint: {
    plugins: ["eslint", "typescript", "unicorn", "oxc", "import"],
    jsPlugins: [{ name: "tinker", specifier: "@tinkered/cli/lint" }],
    rules: {
      "typescript/no-floating-promises": "error",
      "tinker/cell-write": "warn",
    },
    options: { typeAware: true, typeCheck: false },
    overrides: [{ files: ["src/**", "cmds/**"], rules: gates }],
  },
});
