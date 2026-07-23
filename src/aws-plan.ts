/**
 * aft — plain-language list of AWS resources a deploy will create/use.
 * Shown on dry-run and before live deploy so ownership is obvious.
 */
export function formatAwsResourcePlan(mode: "static" | "ssr"): string {
  if (mode === "ssr") {
    return [
      "In your AWS account this deploy will create/use:",
      "  • S3 bucket — static assets + ISR cache objects",
      "  • CloudFront distribution + OACs — public HTTPS edge",
      "  • Lambda (server, optional image + revalidation) — Next.js SSR",
      "  • DynamoDB table — OpenNext ISR / revalidation tags",
      "  • SQS queue — on-demand revalidation jobs",
      "  • IAM role — Lambda execution permissions",
      "  • CloudWatch log groups — Lambda logs",
      "You own these; aft destroy removes them. (Vercel hides this stack.)",
    ].join("\n");
  }
  return [
    "In your AWS account this deploy will create/use:",
    "  • S3 bucket — site files (versioned under /d/{deployId}/)",
    "  • CloudFront distribution + OAC — public HTTPS edge",
    "  • CloudFront Functions — /d/ preview + /e/{env}/ routing",
    "You own these; aft destroy removes them.",
  ].join("\n");
}
