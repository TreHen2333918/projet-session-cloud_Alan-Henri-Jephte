import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `base` is "/" because Firebase Hosting serves the app from the root of its domain
// (https://projet-final-cloud.web.app/). It used to be "/outil_marie/" for the old GitHub Pages
// URL; if the app is ever served from a sub-path again, this has to change with it.
export default defineConfig({
  base: "/",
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
