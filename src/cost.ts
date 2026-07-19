/**
 * aft — rough local cost estimates (not AWS Cost Explorer).
 *
 * Uses public list-price style constants for a low-traffic static site.
 * Shown as estimates only — real bills vary by region, traffic, and Free Tier.
 */
export type CostEstimate = {
  /** Assumed monthly transfer (GB) for the “low traffic” label */
  assumedTransferGb: number;
  storageUsd: number;
  transferUsd: number;
  /** CloudFront distribution base is $0 in many regions for request pricing only;
   * we include a small CDN request cushion. */
  requestsUsd: number;
  totalUsd: number;
  label: string;
};

/** Approximate us-east-1 list rates (USD). */
const S3_STORAGE_PER_GB_MONTH = 0.023;
const CF_TRANSFER_PER_GB = 0.085; // first 10TB tier, rough
const CF_REQUESTS_PER_10K = 0.0075;

/** Estimate monthly cost for a static site of `bytes` with low traffic. */
export function estimateMonthlyCost(bytes: number): CostEstimate {
  const sizeGb = Math.max(bytes, 1) / (1024 * 1024 * 1024);
  const assumedTransferGb = 10; // “low traffic” assumption
  const assumedRequests = 100_000; // ~10k pageviews with assets

  const storageUsd = sizeGb * S3_STORAGE_PER_GB_MONTH;
  const transferUsd = assumedTransferGb * CF_TRANSFER_PER_GB;
  const requestsUsd = (assumedRequests / 10_000) * CF_REQUESTS_PER_10K;
  const totalUsd = storageUsd + transferUsd + requestsUsd;

  return {
    assumedTransferGb,
    storageUsd,
    transferUsd,
    requestsUsd,
    totalUsd,
    label: `Est. ~$${totalUsd.toFixed(2)}/mo at ~${assumedTransferGb} GB transfer (estimate, not your bill)`,
  };
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
