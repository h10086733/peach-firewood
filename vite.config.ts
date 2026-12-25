import { defineConfig } from "vite";

export default defineConfig({
  // Relative paths let the build run from any folder, including inside a ZIP package.
  base: "./",
  build: {
    modulePreload: true,
    assetsInlineLimit: 2048,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "three", test: /node_modules[\\/]three/ },
            { name: "rapier", test: /node_modules[\\/]@dimforge/ },
          ],
        },
      },
    },
  },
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
