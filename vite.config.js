import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  base: "/Lanshare/",    // required for GitHub Pages subdirectory deployment
  server: {
    host: "0.0.0.0", // expose to LAN
    port: 5173,
  },
});
