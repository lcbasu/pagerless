import { fileURLToPath } from "node:url";

/** The mini proofsource monorepo the CLI tests run against (Go Gin api, Temporal worker, Node, Pages, Python, Terraform). */
export const FIXTURE: string = fileURLToPath(new URL("../../fixtures/proofsource", import.meta.url));
