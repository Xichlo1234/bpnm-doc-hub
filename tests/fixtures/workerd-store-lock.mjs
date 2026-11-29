// Local workerd fixture only. Finish one fetch with its DB operation still pending,
// as can happen when a client disconnects before the request's cleanup executes.
import app from '../../src/server/index.ts';

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname === '/fixture/abandon') {
      let entered;
      const started = new Promise((resolve) => { entered = resolve; });
      const stalledDb = {
        prepare() {
          return { first() { entered(); return new Promise(() => {}); } };
        },
      };
      void app.fetch(new Request(new URL('/api/health', request.url)), { ...env, DB: stalledDb }, ctx);
      await started;
      return new Response('owner finished');
    }
    return app.fetch(request, env, ctx);
  },
};
