import { fileURLToPath } from "node:url";

/** The mini proofsource monorepo the CLI tests run against (Go Gin api, Temporal worker, Node, Pages, Python, Terraform). */
export const FIXTURE: string = fileURLToPath(new URL("../../fixtures/proofsource", import.meta.url));

/** Shaped like the real proofsource monorepo: deployed services, one-off Go tools, Pages, Lambdas, Terraform. */
export const MONO: string = fileURLToPath(new URL("../../fixtures/proofsource-mono", import.meta.url));

/** One small app per framework connect wires (Next.js, Nuxt, SvelteKit, Astro, Nest, Hono, Bun, Deno, Expo…). */
export const FRAMEWORKS: string = fileURLToPath(new URL("../../fixtures/frameworks", import.meta.url));

/** Apps on people's devices: SwiftUI, UIKit, Android (Kotlin, Java), Flutter, MV3 and WXT extensions. */
export const DEVICES: string = fileURLToPath(new URL("../../fixtures/devices", import.meta.url));
