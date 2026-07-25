/**
 * aft — rough local cost estimates (not AWS Cost Explorer).
 *
 * Per-service breakdown so the workset UI can show what each stack uses
 * and an honest “low traffic” monthly estimate. Real bills vary by region,
 * traffic, Free Tier, and idle Lambda/Dynamo.
 */
import {
  aftCloudFrontFunctionNames,
  aftEnvFunctionName,
  aftOacName,
  aftOacNames,
  aftPreviewFunctionName,
} from "./resource-names.js";

export type CostLine = {
  service: string;
  resource: string;
  usd: number;
  note: string;
};

export type StackCostEstimate = {
  mode: "static" | "ssr";
  assumedTransferGb: number;
  lines: CostLine[];
  totalUsd: number;
  label: string;
  disclaimer: string;
};

export type CostEstimate = {
  assumedTransferGb: number;
  storageUsd: number;
  transferUsd: number;
  requestsUsd: number;
  totalUsd: number;
  label: string;
};

/** Approximate us-east-1 list rates (USD). */
const S3_STORAGE_PER_GB_MONTH = 0.023;
const CF_TRANSFER_PER_GB = 0.085;
const CF_REQUESTS_PER_10K = 0.0075;
/** Lambda: ~$0.20 / 1M requests + ~$0.0000166667 / GB-s — low traffic cushion */
const LAMBDA_REQUESTS_USD = 0.2; // ~1M invokes cushion scaled down for low traffic → use fixed
const LAMBDA_COMPUTE_USD = 0.5; // ~idle+warm low traffic ballpark for 3 fns
const DYNAMO_USD = 0.25; // on-demand low traffic cushion
const SQS_USD = 0.05;

/** Estimate monthly cost for a static site of `bytes` with low traffic. */
export function estimateMonthlyCost(bytes: number): CostEstimate {
  const stack = estimateStackCost("static", bytes);
  const storage = stack.lines.find((l) => l.service === "S3")?.usd ?? 0;
  const transfer = stack.lines.find((l) => l.resource.includes("transfer"))?.usd ?? 0;
  const requests = stack.lines.find((l) => l.resource.includes("requests"))?.usd ?? 0;
  return {
    assumedTransferGb: stack.assumedTransferGb,
    storageUsd: storage,
    transferUsd: transfer,
    requestsUsd: requests,
    totalUsd: stack.totalUsd,
    label: stack.label,
  };
}

/**
 * Transparent per-service estimate for static (S3+CF) or SSR (OpenNext) stacks.
 */
export function estimateStackCost(
  mode: "static" | "ssr",
  bytes = 0,
): StackCostEstimate {
  const sizeGb = Math.max(bytes, 1) / (1024 * 1024 * 1024);
  const assumedTransferGb = 10;
  const assumedRequests = 100_000;

  const lines: CostLine[] = [
    {
      service: "S3",
      resource: "Object storage",
      usd: sizeGb * S3_STORAGE_PER_GB_MONTH,
      note: `${formatBytes(bytes)} stored (list price ~$${S3_STORAGE_PER_GB_MONTH}/GB-mo)`,
    },
    {
      service: "CloudFront",
      resource: "Data transfer out",
      usd: assumedTransferGb * CF_TRANSFER_PER_GB,
      note: `Assumes ~${assumedTransferGb} GB/mo viewer traffic`,
    },
    {
      service: "CloudFront",
      resource: "HTTPS requests",
      usd: (assumedRequests / 10_000) * CF_REQUESTS_PER_10K,
      note: `Assumes ~${(assumedRequests / 1000).toFixed(0)}k requests/mo`,
    },
  ];

  if (mode === "ssr") {
    lines.push(
      {
        service: "Lambda",
        resource: "Server + image + revalidate",
        usd: LAMBDA_REQUESTS_USD * 0.1 + LAMBDA_COMPUTE_USD * 0.4,
        note: "Low-traffic cushion for 3 functions (not Free Tier)",
      },
      {
        service: "DynamoDB",
        resource: "ISR / revalidation table",
        usd: DYNAMO_USD,
        note: "On-demand low-traffic cushion",
      },
      {
        service: "SQS",
        resource: "Revalidation queue",
        usd: SQS_USD,
        note: "FIFO queue, low volume",
      },
      {
        service: "IAM",
        resource: "Execution role",
        usd: 0,
        note: "No charge",
      },
    );
  }

  const totalUsd = lines.reduce((s, l) => s + l.usd, 0);
  return {
    mode,
    assumedTransferGb,
    lines,
    totalUsd,
    label: `Est. ~$${totalUsd.toFixed(2)}/mo at ~${assumedTransferGb} GB transfer`,
    disclaimer:
      "Estimate only — not your AWS bill. Free Tier, region, and real traffic change this.",
  };
}

/** Inventory rows shown in the UI (what aft created for this project). */
export type InventoryItem = {
  service: string;
  kind: string;
  id: string;
  detail?: string;
};

export function inventoryFromState(
  state: {
    mode?: "static" | "ssr";
    bucket?: string;
    distributionId?: string;
    domainName?: string;
    region?: string;
    serverFunctionName?: string;
    imageFunctionName?: string;
    revalidationFunctionName?: string;
    cacheTableName?: string;
    revalidationQueueUrl?: string;
    lambdaRoleName?: string;
    oacId?: string;
    oacName?: string;
    lambdaOacId?: string;
    lambdaOacName?: string;
    cloudFrontFunctionNames?: string[];
  },
  opts?: { project?: string },
): InventoryItem[] {
  const mode = state.mode ?? "static";
  const items: InventoryItem[] = [];
  if (state.bucket) {
    items.push({
      service: "S3",
      kind: "Bucket",
      id: state.bucket,
      detail: state.region,
    });
  }
  if (state.distributionId) {
    items.push({
      service: "CloudFront",
      kind: "Distribution",
      id: state.distributionId,
      detail: state.domainName ? `https://${state.domainName}` : undefined,
    });
  }

  // Guessed names cover older state files missing IDs. Keep guesses mode-aware
  // so a static project never lists Lambda OAC / SSR-only CloudFront Functions.
  const guessedOacs = opts?.project
    ? mode === "ssr"
      ? aftOacNames(opts.project)
      : [aftOacName(opts.project)]
    : [];
  const oacLabels = [
    state.oacName ?? state.oacId,
    ...(mode === "ssr" || state.lambdaOacId || state.lambdaOacName
      ? [state.lambdaOacName ?? state.lambdaOacId]
      : []),
    ...guessedOacs,
  ].filter(Boolean) as string[];
  for (const id of [...new Set(oacLabels)]) {
    items.push({
      service: "CloudFront",
      kind: "OAC",
      id,
      detail: "Origin Access Control",
    });
  }

  const guessedFns = opts?.project
    ? mode === "ssr"
      ? aftCloudFrontFunctionNames(opts.project)
      : [aftPreviewFunctionName(opts.project), aftEnvFunctionName(opts.project)]
    : [];
  const fnNames = [
    ...(state.cloudFrontFunctionNames ?? []),
    ...guessedFns,
  ];
  for (const name of [...new Set(fnNames)]) {
    items.push({
      service: "CloudFront",
      kind: "Function",
      id: name,
    });
  }

  if (mode === "ssr") {
    for (const [kind, name] of [
      ["Server function", state.serverFunctionName],
      ["Image function", state.imageFunctionName],
      ["Revalidate function", state.revalidationFunctionName],
    ] as const) {
      if (name) {
        items.push({ service: "Lambda", kind, id: name });
        items.push({
          service: "CloudWatch",
          kind: "Log group",
          id: `/aws/lambda/${name}`,
        });
      }
    }
    if (state.cacheTableName) {
      items.push({
        service: "DynamoDB",
        kind: "Table",
        id: state.cacheTableName,
      });
    }
    if (state.revalidationQueueUrl) {
      const q =
        state.revalidationQueueUrl.split("/").pop() ??
        state.revalidationQueueUrl;
      items.push({ service: "SQS", kind: "Queue", id: q });
    }
    if (state.lambdaRoleName) {
      items.push({
        service: "IAM",
        kind: "Role",
        id: state.lambdaRoleName,
        detail: "Execution role for OpenNext Lambdas",
      });
    }
  }
  return items;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
