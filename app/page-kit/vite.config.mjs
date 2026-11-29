import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "../manage-ui/node_modules/vite/dist/node/index.js";
import react from "../manage-ui/node_modules/@vitejs/plugin-react/dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const manageNodeModules = path.resolve(__dirname, "../manage-ui/node_modules");

export default defineConfig({
  root: __dirname,
  plugins: [react({ jsxRuntime: "classic" })],
  resolve: {
    alias: {
      "@base-ui/react/select": path.join(manageNodeModules, "@base-ui/react/esm/select/index.js"),
      react: path.join(manageNodeModules, "react"),
      "react-dom/client": path.join(manageNodeModules, "react-dom/client.js"),
      "react-dom": path.join(manageNodeModules, "react-dom"),
      scheduler: path.join(manageNodeModules, "scheduler"),
    },
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  build: {
    outDir: path.resolve(__dirname, "dist"),
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: path.resolve(__dirname, "src/runtime.tsx"),
      name: "ShoggothPageRuntime",
      formats: ["iife"],
      fileName: () => "page-runtime.js",
    },
    rollupOptions: {
      output: {
        assetFileNames: (assetInfo) => {
          if (assetInfo.name && assetInfo.name.endsWith(".css")) {
            return "page-runtime.css";
          }
          return "[name][extname]";
        },
      },
    },
  },
});
