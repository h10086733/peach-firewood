import { defineConfig } from "vite";

export default defineConfig({
  // Relative paths let the build run from any folder, including inside a ZIP package.
  base: "./",
  server: {
    host: "127.0.0.1",
    port: 4317,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 4317,
    strictPort: true,
  },
});
