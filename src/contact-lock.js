/**
 * Per-contact ordering for the debounce.
 *
 * When a customer sends several messages in a row, each one starts a flow
 * run. Every run takes a ticket for the contact, waits, and then checks that
 * its ticket is still the newest. Only the newest run answers. Message ids
 * cannot be compared for this, because two messages can arrive in the same
 * second.
 */

/** In-memory lock. Works in one process only: tests and a single local instance. */
export function createMemoryLock() {
  const latest = new Map();
  let counter = 0;
  return {
    async take(key) {
      counter += 1;
      latest.set(key, counter);
      return counter;
    },
    async isLatest(key, ticket) {
      return latest.get(key) === ticket;
    },
  };
}

/**
 * Durable Object that keeps the counter for one contact. Requests to a
 * Durable Object are processed one at a time, so the counter has no races.
 * On Workers, requests land on different instances and an in-memory lock
 * would not be shared.
 */
export class ContactLock {
  constructor(state) {
    this.state = state;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    const current = (await this.state.storage.get('ticket')) || 0;
    if (path === '/take') {
      await this.state.storage.put('ticket', current + 1);
      return new Response(String(current + 1));
    }
    if (path === '/latest') return new Response(String(current));
    return new Response('', { status: 404 });
  }
}

/** Lock backed by a Durable Object namespace binding. */
export function createDurableLock(namespace) {
  const call = async (key, path) => {
    const res = await namespace.get(namespace.idFromName(key)).fetch(`https://lock${path}`);
    return Number(await res.text());
  };
  return {
    take: (key) => call(key, '/take'),
    isLatest: async (key, ticket) => (await call(key, '/latest')) === ticket,
  };
}
