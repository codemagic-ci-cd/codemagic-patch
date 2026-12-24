import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Prebundle the linked CommonJS workspace so Vite's dev server can resolve its re-exports.
  optimizeDeps: { include: ["@codemagic/patch-shared"] },
  server: {
    proxy: {
      // 127.0.0.1, not localhost: the dev API binds IPv4 and localhost can
      // resolve to IPv6 ::1, which the proxy then can't reach. Overridable
      // for a dev API on a non-default port (e.g. a port-shifted eval stack).
      "/v1": process.env.VITE_API_PROXY_TARGET ?? "http://127.0.0.1:3000",
    },
  },
});
