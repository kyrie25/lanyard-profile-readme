import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { readResponseBytes } from "../src/features/card/server/read-response-bytes.ts";
import {
  isNameplateSku,
  maxNameplateWebpBytes,
  nameplateCacheHash,
  nameplateCacheLimit,
  nameplateCacheOrder,
  nameplateDispatchKey,
} from "../src/server/nameplate-cache-config.ts";

import Redis from "ioredis";

const runFfmpeg = promisify(execFile);
const maxVideoBytes = 2_000_000;
const unavailableTtlSeconds = 86_400;

// KEYS: image hash and insertion-order set. ARGV: sku, webp, inserted-at (ms), limit.
const storeScript = `
redis.call("HSET", KEYS[1], ARGV[1], ARGV[2])
redis.call("ZADD", KEYS[2], ARGV[3], ARGV[1])
for _ = 1, redis.call("ZCARD", KEYS[2]) - tonumber(ARGV[4]) do
  local oldest = redis.call("ZPOPMIN", KEYS[2])
  redis.call("HDEL", KEYS[1], oldest[1])
end
return redis.call("HLEN", KEYS[1])
`;

class UnavailableError extends Error {}

async function fetchVideo(sku) {
  const response = await fetch(`https://cdn.discordapp.com/media/v1/collectibles-shop/${sku}/video`, {
    redirect: "manual",
    signal: AbortSignal.timeout(3000),
  });

  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    const message = `Discord answered with HTTP ${response.status}`;
    // Only a missing video is final. Any other answer may clear up, so the job fails and the pending claim expires.
    if (response.status !== 404 && response.status !== 410) throw new Error(message);
    throw new UnavailableError(message);
  }

  const input = await readResponseBytes(response, maxVideoBytes);
  if (!input) throw new UnavailableError("the nameplate video is empty or exceeds 2 MB");
  return input;
}

async function convertVideo(input) {
  // FFmpeg's native VP9 decoder drops the alpha channel in Discord's WebM files.
  const conversion = runFfmpeg(
    "ffmpeg",
    [
      "-loglevel",
      "error",
      "-max_alloc",
      "33554432",
      "-threads",
      "2",
      "-c:v",
      "libvpx-vp9",
      "-f",
      "webm",
      "-i",
      "pipe:0",
      "-map",
      "0:v:0",
      "-filter_threads",
      "1",
      "-vf",
      "fps=12,scale=384:72:force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-c:v",
      "libwebp_anim",
      "-threads",
      "1",
      "-quality",
      "60",
      "-compression_level",
      "1",
      "-loop",
      "0",
      "-f",
      "webp",
      "pipe:1",
    ],
    { encoding: "buffer", timeout: 5000, maxBuffer: maxNameplateWebpBytes, killSignal: "SIGKILL" },
  );
  conversion.child.stdin?.on("error", () => {}).end(input);

  let stdout;
  try {
    ({ stdout } = await conversion);
  } catch (error) {
    // A spawn failure belongs to the runner, while an exit, timeout or oversized output belongs to the video.
    const { code, killed, stderr } = error ?? {};
    if (typeof code === "string" && code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
    const detail = stderr?.toString().trim().split("\n")[0].slice(0, 300);
    const reason = killed
      ? "it exceeded the 5 s limit"
      : code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
        ? "the output exceeds the size cap"
        : detail || (typeof code === "number" ? `it exited with code ${code}` : "unknown error");
    throw new UnavailableError(`FFmpeg could not encode the video (${reason})`);
  }
  if (stdout.toString("ascii", 8, 12) !== "WEBP") throw new UnavailableError("FFmpeg returned an invalid WebP");
  return stdout;
}

async function convertNameplate(redis, sku) {
  const cached = await redis.hgetBuffer(nameplateCacheHash, sku);
  if (cached?.length) {
    console.log(`Nameplate ${sku} is already cached (${cached.length} bytes)`);
    return;
  }

  let webp;
  try {
    webp = await convertVideo(await fetchVideo(sku));
  } catch (error) {
    if (!(error instanceof UnavailableError)) throw error;
    await redis.set(nameplateDispatchKey(sku), "unavailable", "EX", unavailableTtlSeconds);
    console.log(`Nameplate ${sku} is unavailable: ${error.message}`);
    return;
  }

  const size = await redis.eval(
    storeScript,
    2,
    nameplateCacheHash,
    nameplateCacheOrder,
    sku,
    webp,
    Date.now(),
    nameplateCacheLimit,
  );
  console.log(`Cached nameplate ${sku} (${webp.length} bytes, cache holds ${size} entries)`);
}

function describe(error) {
  const message = error instanceof Error ? error.message : String(error);
  const url = process.env.REDIS_URL;
  return url ? message.split(url).join("[redacted]") : message;
}

async function main() {
  const [sku] = process.argv.slice(2);
  if (process.argv.length !== 3 || !isNameplateSku(sku)) {
    console.error("Usage: node scripts/convert-nameplate.mjs <nameplate sku>");
    process.exitCode = 2;
    return;
  }
  if (!process.env.REDIS_URL) throw new Error("REDIS_URL is not set");

  const redis = new Redis(process.env.REDIS_URL, {
    connectTimeout: 10_000,
    commandTimeout: 15_000,
    maxRetriesPerRequest: 2,
    retryStrategy: attempts => (attempts <= 2 ? attempts * 500 : null),
  });
  redis.on("error", () => {});
  try {
    await convertNameplate(redis, sku);
  } finally {
    redis.disconnect();
  }
}

main().catch(error => {
  console.error(`Nameplate conversion failed: ${describe(error)}`);
  process.exitCode = 1;
});
