'use strict';

// A slot covers one file, including the time the bytes spend on the WAN.
// The browser joins before sending a body. SQLite is never locked while waiting.
function createUploadQueue(capacity = 4, leaseMs = 90000, waitMs = 12000) {
  const active = new Map();
  const waiting = new Map();

  function renew(id) {
    clearTimeout(active.get(id));
    const timer = setTimeout(() => release(id), leaseMs);
    timer.unref();
    active.set(id, timer);
  }

  function release(id) {
    clearTimeout(active.get(id));
    active.delete(id);
    while (active.size < capacity && waiting.size) {
      const [next, entry] = waiting.entries().next().value;
      waiting.delete(next);
      renew(next);
      clearTimeout(entry.ttl);
      entry.grant();
    }
  }

  async function acquire(id) {
    if (active.has(id) || active.size < capacity) {
      renew(id);
      return true;
    }
    // Coalesce retries for one transfer. Closed tabs cannot occupy the queue indefinitely.
    if (!waiting.has(id)) {
      let grant;
      const ready = new Promise(resolve => { grant = resolve; });
      waiting.set(id, {ready, grant});
    }
    const entry = waiting.get(id);
    clearTimeout(entry.ttl);
    entry.ttl = setTimeout(() => {
      waiting.delete(id);
      entry.grant();
    }, leaseMs);
    entry.ttl.unref();
    let timer;
    try {
      await Promise.race([entry.ready, new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
      return active.has(id);
    } finally {
      clearTimeout(timer);
    }
  }

  return { acquire, release, has: id => active.has(id), renew };
}

module.exports = { createUploadQueue };

