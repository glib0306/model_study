import bcrypt from 'bcryptjs';

/**
 * bcryptjs is pure JavaScript, so offline installs need no native build tools.
 * Cost 12 takes about 250 ms per hash on a Xeon E-2176G core.
 */
export async function hashPassword(plain: string, rounds: number): Promise<string> {
  return bcrypt.hash(plain, rounds);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

let dummyHash: Promise<string> | null = null;

/** Compare against a throwaway hash when the username does not exist, so both failures take the same time. */
export async function burnPasswordCheck(plain: string, rounds: number): Promise<void> {
  if (!dummyHash) dummyHash = bcrypt.hash('mars-dummy-password', rounds);
  await bcrypt.compare(plain, await dummyHash);
}

export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 72; // bcrypt ignores bytes past 72

export function passwordProblems(pw: string, username?: string): string[] {
  const problems: string[] = [];
  if (pw.length < PASSWORD_MIN_LENGTH) problems.push(`must be at least ${PASSWORD_MIN_LENGTH} characters`);
  if (Buffer.byteLength(pw, 'utf8') > PASSWORD_MAX_LENGTH) problems.push(`must be at most ${PASSWORD_MAX_LENGTH} bytes`);
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(pw)).length;
  if (classes < 3) problems.push('must mix at least three of: lowercase, uppercase, digits, symbols');
  if (username && pw.toLowerCase().includes(username.toLowerCase())) problems.push('must not contain the username');
  return problems;
}
