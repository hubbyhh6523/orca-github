const SPECIFIC: RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\bBearer\s+[A-Za-z0-9\-_~+/=]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk-[A-Za-z0-9-]{20,}/g,
  /\b[si]k_live_[A-Za-z0-9]{16,}/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

const GENERIC =
  /\b(?:api[-_]?key|secret|token|password|passwd|pwd|client[-_]?secret|access[-_]?key)[\w-]*\s*[:=]\s*["']?([A-Za-z0-9+\/=_-]{12,})(?=["'\s,;\]$]|$)/gi;

export function redact(text: string, extras: string[] = []): string {
  let t = text;
  for (const x of extras) if (x && x.length >= 8) t = t.split(x).join("[REDACTED]");
  for (const re of SPECIFIC) t = t.replace(re, "[REDACTED]");
  return t.replace(GENERIC, "[REDACTED]");
}

// 写入前检查内容是否疑似含密钥（只用高置信度规则，避免误杀）
export function hasSecret(text: string): boolean {
  return SPECIFIC.some((re) => text.search(re) >= 0);
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n[已截断，原长 ${text.length} 字符，上限 ${max}]`;
}

const SENSITIVE =
  /(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$)[^/]+)?|\.envrc|\.dev\.vars|\.npmrc|\.pypirc|\.netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]*\.(?:pem|key|p12|pfx|jks|keystore|ppk|kdbx|tfvars)|[^/]*\.tfstate(?:\.[^/]+)?|credentials(?:\.[^/]+)?|secrets?\.(?:json|ya?ml|toml)|service-account[^/]*\.json)$/i;

export const isSensitivePath = (p: string): boolean => SENSITIVE.test(p);
