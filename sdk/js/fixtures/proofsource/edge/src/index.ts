interface Env {
  ORIGIN: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    return fetch(`${env.ORIGIN}${url.pathname}`);
  },
  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    await fetch(`${env.ORIGIN}/warm`);
  },
} satisfies ExportedHandler<Env>;
