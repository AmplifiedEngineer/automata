import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite-plus";
const target = "http://127.0.0.1:" + (process.env.AE_DASHBOARD_PORT ?? "4781");
export default defineConfig({
  plugins:[tailwindcss()],
  root: "web",
  build: { outDir: "../dist", emptyOutDir: true },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (req) => {
            if (
              ["http://127.0.0.1:5173", "http://localhost:5173"].includes(
                String(req.getHeader("origin")),
              )
            )
              req.setHeader("origin", target);
          });
        },
      },
    },
  },
});
