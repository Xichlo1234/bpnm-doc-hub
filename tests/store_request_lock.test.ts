import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDatabase, type SqlDatabase } from '../src/server/db/database';
import { MemoryStore, requests, RequestStores, store, StoreLeaseExpiredError } from '../src/server/db/store';

function gate() {
  let open!: () => void;
  let fail!: (error: Error) => void;
  const wait = new Promise<void>((resolve, reject) => { open = resolve; fail = reject; });
  return { wait, open, fail };
}

const ended = new Error('This promise was created by a request that has since ended');

afterEach(() => vi.useRealTimers());

describe('runRequest', () => {
  it('immediately replaces an abandoned cache when workerd rejects the completion signal', async () => {
    const pool = new RequestStores();
    const db = await getDatabase();
    const abandoned = pool.current;
    await abandoned.sync(db, 'json');
    const doc = abandoned.getDocuments()[0];
    const stalled = gate();
    vi.useFakeTimers();
    const first = pool.runRequest(async () => {
      abandoned.updateDocument(doc.id, { title: 'uncommitted' });
      await stalled.wait;
    });
    // Node cannot reject another request's promise. Substitute the signal seen by the waiter.
    const signal = gate();
    pool['owner']!.done = signal.wait;
    const second = pool.runRequest(async () => {
      expect(pool.current).not.toBe(abandoned);
      await pool.current.sync(db, 'json');
      expect(pool.current.getDocument(doc.id)?.title).toBe(doc.title);
    });
    signal.fail(ended);
    await second;
    expect(vi.getTimerCount()).toBe(0);
    stalled.open();
    await first;
  });

  it.each([false, true])('reuses a clean cache after a handler finishes (throws: %s)', async (throws) => {
    const pool = new RequestStores();
    const db = await getDatabase();
    const cache = pool.current;
    await cache.sync(db, 'json');
    const reload = vi.spyOn(cache as any, 'reload');
    const previous = gate();
    vi.useFakeTimers();
    const first = pool.runRequest(async () => {
      await previous.wait;
      if (throws) throw ended;
    });
    const second = pool.runRequest(async () => {
      expect(pool.current).toBe(cache);
      await pool.current.sync(db, 'json');
    });
    previous.open();
    if (throws) await expect(first).rejects.toBe(ended);
    else await first;
    await second;
    expect(reload).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reloads from the database after the owner rejects and releases the next two callers', async () => {
    const pool = new RequestStores();
    const db = await getDatabase();
    await pool.current.sync(db, 'json');
    const doc = pool.current.getDocuments()[0];
    const previous = gate();
    const first = pool.runRequest(async () => {
      pool.current.updateDocument(doc.id, { title: 'uncommitted' });
      return previous.wait;
    });
    const second = pool.runRequest(async () => {
      await pool.current.sync(db, 'json');
      expect(pool.current.getDocument(doc.id)?.title).toBe(doc.title);
      await pool.current.flush(db);
    });
    const failed = expect(first).rejects.toBe(ended);
    previous.fail(ended);
    await failed;
    await second;
    await expect(pool.runRequest(async () => 'third')).resolves.toBe('third');
  });

  it('keeps concurrent handlers sequential and releases ownership when a handler throws', async () => {
    const pool = new RequestStores();
    const previous = gate();
    const order: string[] = [];
    const first = pool.runRequest(async () => {
      order.push('first:enter');
      await previous.wait;
      order.push('first:leave');
      throw new Error('route failed');
    });
    const second = pool.runRequest(async () => { order.push('second'); });
    expect(order).toEqual(['first:enter']);
    previous.open();
    await expect(first).rejects.toThrow('route failed');
    await second;
    expect(order).toEqual(['first:enter', 'first:leave', 'second']);
  });

  it('recovers a stalled handler, fences its late flush and ignores its late release', async () => {
    const db = await getDatabase();
    await store.sync(db, 'json');
    const doc = store.getDocuments()[0];
    vi.useFakeTimers();
    const old = gate();
    const next = gate();
    const secondEntered = gate();
    const first = requests.runRequest(async () => {
      store.updateDocument(doc.id, { title: 'abandoned' });
      await old.wait;
      expect(store.getDocument(doc.id)?.title).toBe('abandoned');
      await expect(store.flush(db)).rejects.toBeInstanceOf(StoreLeaseExpiredError);
    });
    const second = requests.runRequest(async () => {
      await store.sync(db, 'json');
      expect(store.getDocument(doc.id)?.title).toBe(doc.title);
      secondEntered.open();
      await next.wait;
      await store.flush(db);
    });
    // No completion, rejection or finally from the first owner before takeover.
    await vi.advanceTimersByTimeAsync(9_999);
    expect(store.getDocument(doc.id)?.title).toBe('abandoned');
    await vi.advanceTimersByTimeAsync(1);
    await secondEntered.wait;
    old.open();
    await first;
    let entered = false;
    const third = requests.runRequest(async () => { entered = true; });
    await vi.advanceTimersByTimeAsync(15);
    expect(entered).toBe(false);
    next.open();
    await second;
    await vi.advanceTimersByTimeAsync(25);
    await third;
    expect(entered).toBe(true);
    const row = await db.prepare('SELECT title FROM documents WHERE id = ?').bind(doc.id).first();
    expect(row?.title).toBe(doc.title);
  });
});

function holdFirstBatch(db: SqlDatabase) {
  const entered = gate();
  const release = gate();
  const delayed: SqlDatabase = {
    prepare: (sql) => db.prepare(sql),
    batch: async (statements) => {
      entered.open();
      await release.wait;
      return db.batch(statements);
    },
  };
  return { delayed, entered, release };
}

describe('sync/flush database lock', () => {
  it.each([false, true])('serializes database operations, including after a rejection (%s)', async (fail) => {
    const cache = new MemoryStore();
    const db = await getDatabase();
    const { delayed, entered, release } = holdFirstBatch(db);
    const first = cache.sync(delayed, 'json');
    await entered.wait;
    let finished = false;
    const second = cache.sync(db, 'json').then(() => { finished = true; });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(finished).toBe(false);
    if (fail) {
      const failed = expect(first).rejects.toThrow();
      release.fail(ended);
      await failed;
    } else {
      release.open();
      await first;
    }
    await second;
    await expect(cache.flush(db)).resolves.toBeUndefined();
  });

  it('reads back a transaction that D1 finished after the cache was replaced', async () => {
    const pool = new RequestStores(100);
    const db = await getDatabase();
    await pool.current.sync(db, 'json');
    const doc = pool.current.getDocuments()[0];
    const { delayed, entered, release } = holdFirstBatch(db);
    vi.useFakeTimers();
    const first = pool.runRequest(async () => {
      pool.current.updateDocument(doc.id, { title: 'committed late' });
      await pool.current.flush(delayed);
    });
    await entered.wait;
    const second = pool.runRequest(async () => {
      await pool.current.sync(db, 'json');
      return pool.current.getDocument(doc.id)?.title;
    });
    await vi.advanceTimersByTimeAsync(101);
    expect(await second).toBe(doc.title);
    release.open();
    await first;
    await pool.runRequest(async () => {
      await pool.current.sync(db, 'json');
      expect(pool.current.getDocument(doc.id)?.title).toBe('committed late');
    });
  });

  it('a stalled database operation cannot hold the successor’s cache', async () => {
    const pool = new RequestStores(100);
    const db = await getDatabase();
    const { delayed, entered } = holdFirstBatch(db);
    vi.useFakeTimers();
    void pool.runRequest(() => pool.current.sync(delayed, 'json'));
    await entered.wait;
    const second = pool.runRequest(async () => {
      await pool.current.sync(db, 'json');
      await pool.current.flush(db);
      return pool.current.getDocuments().length;
    });
    await vi.advanceTimersByTimeAsync(101);
    expect(await second).toBeGreaterThan(0);
  });
});
