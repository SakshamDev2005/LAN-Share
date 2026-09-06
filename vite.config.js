import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  optimizeDeps: {
    include: ["react", "react-dom"],
    // Prevent Vite from trying to pre-bundle Node-only packages
    exclude: ["ws"],
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    strictPort: true,
    hmr: {
      // Tell the browser to connect HMR WebSocket back to localhost
      // (fixes "failed to connect to websocket" when host is 0.0.0.0)
      host: "localhost",
      protocol: "ws",
    },
  },
});
