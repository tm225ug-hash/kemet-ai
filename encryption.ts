import crypto from 'crypto';
import dotenv from 'dotenv';
dotenv.config();

// Must be exactly 32 bytes (256 bits) for aes-256-cbc
// If not provided in environment, generate a fallback one (WARNING: existing data will be lost on restart if dynamic)
const ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || crypto.randomBytes(32).toString('hex').substring(0, 32);
const IV_LENGTH = 16; // For AES, this is always 16

export function encrypt(text: string): string {
    if (!text) return text;

    let iv = crypto.randomBytes(IV_LENGTH);
    let cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(ENCRYPTION_KEY), iv);
    let encrypted = cipher.update(text);

    encrypted = Buffer.concat([encrypted, cipher.final()]);

    return iv.toString('hex') + ':' + encrypted.toString('hex');
}

export function decrypt(text: string): string {
    if (!text || !text.includes(':')) return text; // Not encrypted or empty

    try {
        let textParts = text.split(':');
        let iv = Buffer.from(textParts.shift()!, 'hex');
        let encryptedText = Buffer.from(textParts.join(':'), 'hex');

        let decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(ENCRYPTION_KEY), iv);
        let decrypted = decipher.update(encryptedText);

        decrypted = Buffer.concat([decrypted, decipher.final()]);

        return decrypted.toString();
    } catch (e) {
        console.error("Decryption failed", e);
        return ""; // Fallback or throw error
    }
}
