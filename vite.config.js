import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./", // relative paths — works on any host path (GitHub Pages, Vercel, etc.)
  plugins: [react()],
  server: {
    host: "0.0.0.0", // expose to LAN
    port: 5173,
  },
});
