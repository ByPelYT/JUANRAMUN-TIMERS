import path from "path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv } from "vite";

import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";

const workspaceRoot = path.resolve(import.meta.dirname, "..", "..");

export default defineConfig(async ({ command, mode }) => {
  const env = loadEnv(mode, workspaceRoot, [
    "PORT",
    "BASE_PATH",
    "VITE_API_BASE_URL",
  ]);
  const rawPort =
    command === "build" ? undefined : (process.env.PORT ?? env.PORT);
  const defaultPort = mode === "production" ? 4173 : 5173;
  const port = rawPort ? Number(rawPort) : defaultPort;
  const apiPort = process.env.API_PORT ?? "3001";
  const configuredApiUrl =
    process.env.VITE_API_BASE_URL ?? env.VITE_API_BASE_URL;
  const apiProxyTarget =
    configuredApiUrl?.trim().replace(/\/+$/, "") ||
    `http://127.0.0.1:${apiPort}`;

  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT value: "${rawPort}"`);
  }
  if (
    !configuredApiUrl &&
    (!/^\d+$/.test(apiPort) || Number(apiPort) <= 0 || Number(apiPort) > 65535)
  ) {
    throw new Error(`Invalid API_PORT value: "${apiPort}"`);
  }
  if (configuredApiUrl) {
    try {
      const target = new URL(apiProxyTarget);
      if (target.protocol !== "http:" && target.protocol !== "https:") {
        throw new Error();
      }
    } catch {
      throw new Error("VITE_API_BASE_URL must be a valid HTTP(S) API origin.");
    }
  }

  const basePath = process.env.BASE_PATH ?? env.BASE_PATH;

  if (!basePath) {
    throw new Error(
      "BASE_PATH environment variable is required but was not provided.",
    );
  }

  return {
    envDir: workspaceRoot,
    base: basePath,
    plugins: [
      react(),
      tailwindcss(),
      runtimeErrorOverlay(),
      ...(process.env.NODE_ENV !== "production" &&
      process.env.REPL_ID !== undefined
        ? [
            await import("@replit/vite-plugin-cartographer").then((m) =>
              m.cartographer({
                root: path.resolve(import.meta.dirname, ".."),
              }),
            ),
            await import("@replit/vite-plugin-dev-banner").then((m) =>
              m.devBanner(),
            ),
          ]
        : []),
    ],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "src"),
        "@assets": path.resolve(
          import.meta.dirname,
          "..",
          "..",
          "attached_assets",
        ),
      },
      dedupe: ["react", "react-dom"],
    },
    root: path.resolve(import.meta.dirname),
    build: {
      outDir: path.resolve(import.meta.dirname, "dist/public"),
      emptyOutDir: true,
    },
    server: {
      port,
      strictPort: true,
      host: "0.0.0.0",
      allowedHosts: true,
      proxy: {
        "/api": {
          target: apiProxyTarget,
          changeOrigin: true,
        },
      },
      fs: {
        strict: true,
      },
    },
    preview: {
      port,
      host: "0.0.0.0",
      allowedHosts: true,
    },
  };
});
