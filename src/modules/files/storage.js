const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const config = require('../../config');

/** Lokale Ablage. Später austauschbar gegen S3-kompatiblen Speicher mit derselben Schnittstelle. */
function absolutePath(storageKey) {
  const p = path.resolve(config.uploadDir, storageKey);
  if (!p.startsWith(config.uploadDir + path.sep)) throw new Error('Ungültiger Speicherpfad');
  return p;
}

async function save(buffer, extension) {
  const now = new Date();
  const dir = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const key = `${dir}/${crypto.randomUUID()}${extension}`;
  await fs.mkdir(path.join(config.uploadDir, dir), { recursive: true });
  await fs.writeFile(absolutePath(key), buffer, { flag: 'wx' });
  return key;
}

async function remove(storageKey) {
  try {
    await fs.unlink(absolutePath(storageKey));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

module.exports = { save, remove, absolutePath };
