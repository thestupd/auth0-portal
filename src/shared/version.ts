/**
 * The version this build was made from (package.json, which release-please bumps on each release),
 * baked in by vite.config.ts. Shown at the foot of the sidebar and returned by /api/config, so
 * anyone can tell which release a deployment runs. Outside a Vite build (unit tests): "dev".
 */
declare const __APP_VERSION__: string | undefined;

export const VERSION: string = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev";
