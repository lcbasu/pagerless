import type { Page } from "../model.ts";
import { answerPages, answersHub } from "./answers.ts";
import { alternativesHub, altPages, compareHub, vsPages } from "./compare.ts";
import { corePages } from "./core.ts";
import { docsPages } from "./docs.ts";
import { home } from "./home.ts";
import { integrationPages, integrationsHub } from "./integrations.ts";
import { glossaryHub, glossaryPages, guidePages, guidesHub } from "./learn.ts";
import { solutionPages, solutionsHub } from "./solutions.ts";
import { toolPages, toolsHub } from "./tools.ts";

/** Every page on the site, in the order llms.txt and the sitemap list them. */
export function allPages(): Page[] {
  return [
    home,
    ...corePages,
    ...docsPages,
    integrationsHub,
    ...integrationPages,
    compareHub,
    ...vsPages,
    alternativesHub,
    ...altPages,
    solutionsHub,
    ...solutionPages,
    answersHub,
    ...answerPages,
    guidesHub,
    ...guidePages,
    glossaryHub,
    ...glossaryPages,
    toolsHub,
    ...toolPages,
  ];
}
