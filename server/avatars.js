import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const AVATAR_MIN_BYTES = 64;
export const DEFAULT_AVATAR_DIR = path.join(moduleDir, 'data', 'uploads', 'avatars');
export const AVATAR_NAME_RE = /^u\d+-[a-f0-9]{12}\.(png|jpg|webp)$/;
export const MIME_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };

/** Carpeta donde se guardan las fotografías subidas (persistente junto a la base de datos). */
export function resolveAvatarDir(dir) {
  if (dir) return path.resolve(dir);
  if (process.env.UPLOAD_DIR) return path.join(path.resolve(process.env.UPLOAD_DIR), 'avatars');
  return DEFAULT_AVATAR_DIR;
}

/** Detecta el formato real por los bytes de cabecera, sin confiar en el Content-Type. */
export function detectImageType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/** Guarda la imagen con un nombre aleatorio e irrepetible. */
export function saveAvatar({ dir, userId, buffer, type }) {
  const target = resolveAvatarDir(dir);
  fs.mkdirSync(target, { recursive: true });
  const name = `u${Number(userId) || 0}-${crypto.randomBytes(6).toString('hex')}.${type}`;
  fs.writeFileSync(path.join(target, name), buffer, { mode: 0o640 });
  return { name, url: `/media/avatars/${name}` };
}

/** Borra una fotografía anterior validando el nombre del archivo. */
export function removeAvatarFile(dir, url) {
  if (!url) return false;
  const name = String(url).split('/').pop();
  if (!AVATAR_NAME_RE.test(name)) return false;
  try {
    fs.unlinkSync(path.join(resolveAvatarDir(dir), name));
    return true;
  } catch {
    return false;
  }
}

/** Devuelve la ruta absoluta solo si el nombre es válido y el archivo existe. */
export function avatarFilePath(dir, name) {
  const safe = String(name ?? '');
  if (!AVATAR_NAME_RE.test(safe)) return null;
  const file = path.join(resolveAvatarDir(dir), safe);
  return fs.existsSync(file) ? file : null;
}
