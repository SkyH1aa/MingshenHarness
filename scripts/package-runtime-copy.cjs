const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const { copyFile, rename, rm } = require('node:fs/promises');
const { pipeline } = require('node:stream/promises');
const { setTimeout: delay } = require('node:timers/promises');

const retryable = new Set(['EPERM', 'EACCES', 'EBUSY']);
const DEFAULT_COPY_ATTEMPTS = 10;
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 15_000;

function retryDelayMs(attempt) {
  return Math.min(RETRY_BASE_DELAY_MS * 2 ** attempt, RETRY_MAX_DELAY_MS);
}

async function hashFile(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

async function streamCopy(source, destination) {
  await pipeline(createReadStream(source), createWriteStream(destination, { flags: 'w' }));
}

async function copyRuntimeFile(source, destination, options = {}) {
  const fastCopy = options.copyFile ?? copyFile;
  const bufferedCopy = options.streamCopy ?? streamCopy;
  const renameFile = options.renameFile ?? rename;
  const removeFile = options.removeFile ?? rm;
  const sleep = options.sleep ?? delay;
  const attempts = options.attempts ?? DEFAULT_COPY_ATTEMPTS;
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const stagedDestination = `${destination}.mingshen-copy-${process.pid}-${attempt}.tmp`;
    let staged = false;
    try {
      try {
        await fastCopy(source, destination);
      } catch (error) {
        if (!retryable.has(error.code)) throw error;
        options.onFallback?.(error.code);
        staged = true;
        // Windows fast-copy can fail while ordinary file I/O remains available.
        try {
          await bufferedCopy(source, stagedDestination);
        } catch (streamError) {
          if (!retryable.has(streamError.code) || !options.nativeCopy) throw streamError;
          try {
            await options.nativeCopy(source, stagedDestination);
          } catch (nativeError) {
            streamError.nativeError = nativeError.message;
            throw streamError;
          }
        }
      }
      const copiedDestination = staged ? stagedDestination : destination;
      const [original, copied] = await Promise.all([hashFile(source), hashFile(copiedDestination)]);
      if (original !== copied) throw new Error(`Runtime copy integrity check failed: ${copiedDestination}`);
      if (staged) {
        // Security filters may deny creating the final DLL name directly while
        // still permitting a staged write and metadata-only rename.
        await removeFile(destination, { force: true }).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
        await renameFile(stagedDestination, destination);
        staged = false;
        if ((await hashFile(destination)) !== original)
          throw new Error(`Runtime copy integrity check failed after rename: ${destination}`);
      }
      return;
    } catch (error) {
      if (!retryable.has(error.code)) throw error;
      lastError = error;
      if (attempt + 1 < attempts) await sleep(retryDelayMs(attempt));
    } finally {
      if (staged)
        await removeFile(stagedDestination, { force: true }).catch(() => {});
    }
  }
  const error = new Error(
    `Unable to copy Electron runtime after ${attempts} attempts (${lastError.code}).\nSource: ${source}\nDestination: ${destination}\n${lastError.message}${lastError.nativeError ? `\nWindows copy: ${lastError.nativeError}` : ''}`,
    { cause: lastError },
  );
  error.code = lastError.code;
  throw error;
}

module.exports = { copyRuntimeFile };
