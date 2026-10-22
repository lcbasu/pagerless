import { type RenderResult, render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { Mock } from "vitest";
import { vi } from "vitest";
import { App } from "./App";
import { createApi } from "./api";
import { type Deps, DepsProvider } from "./context";
import { fakePasskey } from "./lib/passkey";
import { SEED_NOW } from "./mock/data";
import { createMockServer, type MockOptions } from "./mock/server";

/** Render the whole app at `path` on top of the in-memory mock api. */
export type Rendered = RenderResult & {
  server: ReturnType<typeof createMockServer>;
  deps: Deps;
  fetchSpy: Mock<typeof fetch>;
};

export function renderApp(path: string, opts: { deps?: Partial<Deps>; mock?: MockOptions } = {}): Rendered {
  const server = createMockServer({ now: () => SEED_NOW, ...opts.mock });
  const fetchSpy = vi.fn<typeof fetch>(server.fetch);
  const deps: Deps = {
    api: createApi({ fetch: fetchSpy }),
    passkey: fakePasskey(0),
    now: () => SEED_NOW,
    pollMs: 5,
    copy: vi.fn(async () => {}),
    redirect: vi.fn(),
    timeZone: () => "UTC",
    ...opts.deps,
  };
  const utils = render(
    <MemoryRouter initialEntries={[path]}>
      <DepsProvider deps={deps}>
        <App />
      </DepsProvider>
    </MemoryRouter>,
  );
  return { ...utils, server, deps, fetchSpy };
}
