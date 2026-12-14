// Unit tests run in plain Node, without the app's Vite plugins (TanStack Start, Cloudflare).
import { defineConfig } from "vitest/config";

export default defineConfig({ test: { include: ["src/**/*.test.ts"] } });
