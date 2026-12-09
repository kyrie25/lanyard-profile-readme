import { getCloudflareContext } from "@opennextjs/cloudflare";
import Redis from "ioredis";

export interface RedisStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, mode: "EX", duration: number): Promise<unknown>;
  setIfAbsent(key: string, value: string, duration: number): Promise<"OK" | null>;
  hgetBuffer(key: string, field: string): Promise<Buffer | null>;
  hset(key: string, field: string, value: string): Promise<number>;
  hlen(key: string): Promise<number>;
}

let nodeClient: Redis | undefined;

function isWorkerRequest(): boolean {
  try {
    getCloudflareContext();
    return true;
  } catch {
    return false;
  }
}

async function runCommand<T>(fallback: T, command: (client: Redis) => Promise<T>, commandTimeout = 2500): Promise<T> {
  const url = process.env.REDIS_URL;
  if (!url) return fallback;

  if (!isWorkerRequest()) {
    nodeClient ??= new Redis(url, { connectTimeout: 1000, maxRetriesPerRequest: 1 });
    return command(nodeClient);
  }

  // A Worker cannot reuse a TCP socket created by another request.
  const client = new Redis(url, {
    lazyConnect: true,
    connectTimeout: 2000,
    commandTimeout,
    enableReadyCheck: false,
    retryStrategy: () => null,
  });
  client.on("error", () => {});
  try {
    return await command(client);
  } finally {
    client.disconnect();
  }
}

const redis: RedisStore = {
  get: key => runCommand(null, client => client.get(key)),
  set: (key, value, mode, duration) => runCommand<unknown>(null, client => client.set(key, value, mode, duration)),
  setIfAbsent: (key, value, duration) =>
    runCommand<"OK" | null>(null, client => client.set(key, value, "EX", duration, "NX")),
  hgetBuffer: (key, field) => runCommand(null, client => client.hgetBuffer(key, field), 6000),
  hset: (key, field, value) => runCommand(0, client => client.hset(key, field, value)),
  hlen: key => runCommand(0, client => client.hlen(key)),
};

export default redis;
