/**
 * aft — friendly deploy / AWS error formatting (no SDK stack dumps)
 */
import pc from "picocolors";
import { aftCancel, aftLog, aftNote } from "./term.js";

/** Pull the human message out of AWS SDK / generic errors. */
export function awsErrorMessage(err: unknown): string {
  if (err == null) return "Unknown error";
  if (typeof err === "string") return err;

  const e = err as {
    message?: string;
    Error?: { Message?: string; Code?: string };
    Code?: string;
    name?: string;
  };

  const nested = e.Error?.Message;
  if (typeof nested === "string" && nested.trim()) return nested.trim();

  if (typeof e.message === "string" && e.message.trim()) {
    return e.message.trim().replace(/^[A-Za-z]+:\s*/, "");
  }

  return String(err);
}

export function awsErrorCode(err: unknown): string | undefined {
  const e = err as {
    Error?: { Code?: string };
    Code?: string;
    name?: string;
  };
  return e.Error?.Code ?? e.Code ?? e.name;
}

/**
 * Match an AWS error by code, HTTP status, or message.
 *
 * SDK v3 messages are often useless (S3 HeadBucket 404 → name "NotFound",
 * message "UnknownError"), so never classify on message alone.
 */
export function awsErrorMatches(err: unknown, pattern: RegExp): boolean {
  const code = awsErrorCode(err);
  if (code && pattern.test(code)) return true;
  const status = (err as { $metadata?: { httpStatusCode?: number } } | null)
    ?.$metadata?.httpStatusCode;
  if (status !== undefined && pattern.test(String(status))) return true;
  return pattern.test(awsErrorMessage(err));
}

function isCloudFrontVerifyError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("must be verified") &&
    (m.includes("cloudfront") || m.includes("new cloudfront"))
  );
}

/** Actionable hints for known failure modes (generic). */
export function deployErrorHints(message: string): string[] {
  const m = message.toLowerCase();

  if (isCloudFrontVerifyError(message)) {
    return [];
  }

  if (m.includes("could not load credentials") || m.includes("credentials")) {
    return [
      "Check your login: aws sts get-caller-identity",
      "Or pass a profile: aft deploy --profile <name>",
    ];
  }

  if (m.includes("accessdenied") || m.includes("not authorized")) {
    return [
      "This AWS user/role may be missing permissions.",
      "Static apps need S3 + CloudFront; SSR also needs Lambda, IAM, DynamoDB, SQS.",
    ];
  }

  if (m.includes("precondition") || m.includes("ifmatch")) {
    return [
      "Another aft deploy/rollback may be updating this CloudFront distribution at the same time.",
      "Wait a moment and retry.",
    ];
  }

  return [];
}

/** Print a short, copy-pasteable failure — never dump node_modules stacks. */
export function printFriendlyError(
  err: unknown,
  title = "Deploy failed",
): void {
  const message = awsErrorMessage(err);

  if (isCloudFrontVerifyError(message)) {
    const pasteText =
      "Account Verification before I can add new CloudFront resources, currently it is blocked to create";
    aftCancel(title);
    aftNote(
      [
        "This AWS account is not verified for CloudFront yet",
        "(common on new accounts).",
        "",
        "1. Open https://console.aws.amazon.com/support/home#/",
        "2. Create a case → type Account → category Account Verification",
        "3. Use this as the subject / description:",
        "",
        pasteText,
        "",
        "4. When Support marks the case resolved, run aft deploy again.",
      ].join("\n"),
      "What to do",
    );
    aftLog.message(pc.dim(`AWS: ${message}`));
    return;
  }

  const code = awsErrorCode(err);
  const hints = deployErrorHints(message);
  aftCancel(title);

  const body = [
    code && !message.toLowerCase().startsWith(code.toLowerCase())
      ? `${code}  ${message}`
      : message,
    ...hints.map((h) => `→ ${h}`),
  ].join("\n");

  aftNote(body, "Details");
}
