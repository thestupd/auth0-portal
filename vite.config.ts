import { existsSync, readFileSync } from "node:fs";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { brandingFrom } from "./src/shared/branding";

// Settings come from the shell (CI: repo variables) or a git-ignored .env, as in cloudflare.config.ts.
if (existsSync(".env")) process.loadEnvFile(".env");

export default defineConfig({
  resolve: { tsconfigPaths: true },
  // Branding is public (it is shown on every page), so it is baked into both the app and the Worker.
  // __BUILD_ID__ tells a deployment it was redeployed, so it re-applies its Auth0 setup (src/setup/runtime.ts).
  // Unique per build: a build started by branch name gets the branch, not a SHA, as its commit.
  define: {
    __BRANDING__: JSON.stringify(brandingFrom(process.env)),
    // The released version (package.json, kept by release-please): shown in the app and in /api/config.
    __APP_VERSION__: JSON.stringify(JSON.parse(readFileSync("package.json", "utf8")).version),
    __BUILD_ID__: JSON.stringify(
      [process.env.WORKERS_CI_COMMIT_SHA || process.env.GITHUB_SHA, Date.now()].filter(Boolean).join("@"),
    ),
  },
  plugins: [
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    tailwindcss(),
    // Everything sits behind sign-in, so the server only serves the app shell.
    tanstackStart({ spa: { enabled: true } }),
    viteReact(),
  ],
});
