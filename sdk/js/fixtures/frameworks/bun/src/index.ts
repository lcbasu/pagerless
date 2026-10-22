const server = Bun.serve({
  port: 3000,
  fetch(req) {
    return new Response("ok");
  },
});

console.log(`listening on ${server.port}`);
