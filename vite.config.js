import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative `base`: the built index.html loads its scripts and styles relative to itself, so the
// same build works wherever it is served — at the root of Firebase Hosting
// (https://outil-marie.web.app/) or under a GitHub Pages sub-path
// (https://<user>.github.io/<repo>/). The app has no client-side router, so relative paths are
// safe. The old absolute "/outil_marie/" only matched a repo of that name and broke elsewhere.
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    rollupOptions: {
      onwarn(warning, warn) {
        if (warning.code === "INEFFECTIVE_DYNAMIC_IMPORT") return;
        warn(warning);
      }
    }
  }
});
