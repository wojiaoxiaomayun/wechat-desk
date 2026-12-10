import path from "path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  base: mode === "login" ? "/login-assets/" : "/",
  build: mode === "login" ? {
    outDir: "dist/login",
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      input: path.resolve(import.meta.dirname, "login.html"),
      output: {
        entryFileNames: "wechat-login.js",
        assetFileNames: "wechat-login[extname]",
      },
    },
  } : {
    outDir: "dist",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: path.resolve(import.meta.dirname, "src/main.tsx"),
      name: "WeChatShadcnUI",
      formats: ["iife"],
      fileName: () => "wechat-ui.js",
    },
    rollupOptions: {
      output: {
        assetFileNames: (assetInfo) => {
          if (assetInfo.name && assetInfo.name.endsWith(".css")) {
            return "wechat-ui.css";
          }
          return "assets/[name][extname]";
        },
      },
    },
  },
}));
