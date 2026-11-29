// Local smoke-test entrypoint. All ordinary requests use the production worker and lock.
import app from '../src/server/worker';
import { requests } from '../src/server/db/store';

let holding = false;
export default {
  fetch(...args: Parameters<typeof app.fetch>) {
    const path = new URL(args[0].url).pathname;
    if (path === '/test/holding') return new Response(String(holding));
    if (path === '/test/hold') return requests.runRequest(async () => {
      holding = true;
      await new Promise((resolve) => setTimeout(resolve, 60_000));
      holding = false;
      return new Response('finished');
    });
    return app.fetch(...args);
  },
};
