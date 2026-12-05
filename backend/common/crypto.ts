import crypto from 'node:crypto';

let ephemeralDevKey: Buffer | null = null;

function getEncryptionKey(): Buffer {
  const configured = process.env.BACKUP_ENCRYPTION_KEY?.trim();
  if (configured && configured.length >= 32) {
    if (/^[0-9a-fA-F]{64}$/.test(configured)) {
      return Buffer.from(configured, 'hex');
    }
    return crypto.createHash('sha256').update(configured).digest();
  }
  if (!ephemeralDevKey) {
    ephemeralDevKey = crypto.randomBytes(32);
  }
  return ephemeralDevKey;
}

export function encryptBuffer(plaintext: Buffer): Buffer {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  // Format: [4B magic "CBK1"][12B IV][16B AuthTag][Ciphertext]
  return Buffer.concat([Buffer.from('CBK1', 'ascii'), iv, authTag, encrypted]);
}

export function decryptBuffer(payload: Buffer): Buffer {
  if (payload.length < 32 || payload.subarray(0, 4).toString('ascii') !== 'CBK1') {
    throw new Error('Format d’archive chiffrée invalide.');
  }
  const key = getEncryptionKey();
  const iv = payload.subarray(4, 16);
  const authTag = payload.subarray(16, 32);
  const ciphertext = payload.subarray(32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}
