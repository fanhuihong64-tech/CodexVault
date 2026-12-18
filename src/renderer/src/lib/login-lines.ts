export interface ParsedLoginLine {
  line: number;
  email: string;
  password: string;
  totpSecret?: string;
  error?: string;
}

/** Parses one account per line in the format email----password----totpSecret. */
export function parseLoginLines(text: string): ParsedLoginLine[] {
  const result: ParsedLoginLine[] = [];
  const rows = text.split(/\r?\n/);
  rows.forEach((raw, index) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const parts = trimmed.split('----').map((part) => part.trim());
    const email = parts[0] ?? '';
    const password = parts[1] ?? '';
    const totpSecret = parts[2] ?? '';
    const entry: ParsedLoginLine = { line: index + 1, email, password };
    if (parts.length < 2 || !email || !password) {
      entry.error = '格式应为 邮箱----密码----2FA密钥';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      entry.error = '邮箱格式无效';
    } else if (parts.length > 3) {
      entry.error = '字段过多';
    } else if (totpSecret) {
      entry.totpSecret = totpSecret;
    }
    result.push(entry);
  });
  return result;
}
