/**
 * aft — mock AWS clients for unit tests (no real network / credentials).
 *
 * Handlers are keyed by SDK command constructor name (e.g. HeadBucketCommand).
 */
import type { AwsClients } from "../aws.js";

export type AwsCommand = {
  constructor: { name: string };
  input?: Record<string, unknown>;
};

export type SendHandler = (command: AwsCommand) => Promise<unknown> | unknown;

/**
 * Mirrors real AWS SDK v3 "not found" errors: the error *code* lives in
 * `name` and the message is often useless (e.g. S3 HeadBucket 404 →
 * name "NotFound", message "UnknownError"). Production code must classify
 * by code/status, never by message — this shape keeps tests honest.
 */
export class MockNotFoundError extends Error {
  $metadata = { httpStatusCode: 404 };
  constructor(code = "ResourceNotFoundException") {
    super("UnknownError");
    this.name = code;
  }
}

/** Client with a programmable `.send()` — same shape the SDK uses. */
export function mockAwsClient(handlers: Record<string, SendHandler> = {}) {
  return {
    send: async (command: AwsCommand) => {
      const name = command.constructor?.name ?? "UnknownCommand";
      const handler = handlers[name] ?? handlers["*"];
      if (!handler) {
        throw new MockNotFoundError("ResourceNotFoundException");
      }
      return handler(command);
    },
  };
}

export type MockAwsOverrides = {
  accountId?: string;
  region?: string;
  profile?: string;
  s3?: Record<string, SendHandler>;
  cloudfront?: Record<string, SendHandler>;
  sts?: Record<string, SendHandler>;
  lambda?: Record<string, SendHandler>;
  iam?: Record<string, SendHandler>;
  dynamodb?: Record<string, SendHandler>;
  sqs?: Record<string, SendHandler>;
  logs?: Record<string, SendHandler>;
};

/** Full AwsClients stand-in for destroy / probe tests. */
export function createMockAws(overrides: MockAwsOverrides = {}): AwsClients {
  const asClient = <T>(handlers: Record<string, SendHandler> = {}) =>
    mockAwsClient(handlers) as unknown as T;

  return {
    s3: asClient(overrides.s3),
    cloudfront: asClient(overrides.cloudfront),
    sts: asClient(overrides.sts),
    lambda: asClient(overrides.lambda),
    iam: asClient(overrides.iam),
    dynamodb: asClient(overrides.dynamodb),
    sqs: asClient(overrides.sqs),
    logs: asClient(overrides.logs),
    region: overrides.region ?? "us-east-1",
    accountId: overrides.accountId ?? "111122223333",
    profile: overrides.profile,
  };
}

/** Sequence of handlers: call next one each time (then last forever). */
export function sequenceHandlers(
  ...handlers: SendHandler[]
): SendHandler {
  let i = 0;
  return (command) => {
    const handler = handlers[Math.min(i, handlers.length - 1)]!;
    i += 1;
    return handler(command);
  };
}
