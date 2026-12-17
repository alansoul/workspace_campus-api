/**
 * @file password.service.ts
 * @description Cryptographic password hashing and constant-time verification helper for IAM authentication.
 * @architecture Provided by `IamModule` and injected into `AuthService`; uses the `argon2` library (Argon2id).
 */
import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';

/**
 * Wraps Argon2id password hashing and verification for user credentials.
 */
@Injectable()
export class PasswordService {
  /**
   * Hashes a plaintext password using Argon2id (64 MiB memory cost, 3 iterations).
   */
  async hash(password: string): Promise<string> {
    // Why: Argon2id balances resistance against both GPU cracking (memoryCost=64 MiB) and side-channel leaks.
    return argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 2 ** 16,
      timeCost: 3,
    });
  }

  /**
   * Verifies a plaintext password against a stored Argon2 hash, returning `false` on mismatch or malformed hashes.
   */
  async verify(hash: string, plain: string): Promise<boolean> {
    try {
      return await argon2.verify(hash, plain);
    } catch {
      // Why: Treat corrupted/legacy hash formats as invalid credentials rather than throwing a 500 error.
      return false;
    }
  }
}