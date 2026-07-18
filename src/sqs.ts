/**
 * aft — SQS FIFO revalidation queue + Lambda event source for OpenNext
 */
import {
  CreateQueueCommand,
  GetQueueAttributesCommand,
  GetQueueUrlCommand,
  SQSClient,
  QueueNameExists,
} from "@aws-sdk/client-sqs";
import {
  CreateEventSourceMappingCommand,
  ListEventSourceMappingsCommand,
  type LambdaClient,
} from "@aws-sdk/client-lambda";

export function createSqsClient(region: string, credentials?: object) {
  return new SQSClient({
    region,
    ...(credentials ? { credentials: credentials as never } : {}),
  });
}

export function revalidationQueueName(project: string) {
  const safe = project
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .slice(0, 40);
  // FIFO queues must end with .fifo
  return `aft-${safe}-revalidate.fifo`.slice(0, 80);
}

export async function ensureRevalidationQueue(
  sqs: SQSClient,
  queueName: string,
): Promise<{ url: string; arn: string; created: boolean }> {
  try {
    const existing = await sqs.send(
      new GetQueueUrlCommand({ QueueName: queueName }),
    );
    if (existing.QueueUrl) {
      const attrs = await sqs.send(
        new GetQueueAttributesCommand({
          QueueUrl: existing.QueueUrl,
          AttributeNames: ["QueueArn"],
        }),
      );
      const arn = attrs.Attributes?.QueueArn;
      if (!arn) throw new Error(`No ARN for queue ${queueName}`);
      return { url: existing.QueueUrl, arn, created: false };
    }
  } catch {
    // create below
  }

  try {
    const created = await sqs.send(
      new CreateQueueCommand({
        QueueName: queueName,
        Attributes: {
          FifoQueue: "true",
          ContentBasedDeduplication: "true",
          VisibilityTimeout: "60",
        },
      }),
    );
    const url = created.QueueUrl;
    if (!url) throw new Error(`Failed to create queue ${queueName}`);
    const attrs = await sqs.send(
      new GetQueueAttributesCommand({
        QueueUrl: url,
        AttributeNames: ["QueueArn"],
      }),
    );
    const arn = attrs.Attributes?.QueueArn;
    if (!arn) throw new Error(`No ARN for queue ${queueName}`);
    return { url, arn, created: true };
  } catch (err) {
    if (!(err instanceof QueueNameExists)) throw err;
    const existing = await sqs.send(
      new GetQueueUrlCommand({ QueueName: queueName }),
    );
    const url = existing.QueueUrl!;
    const attrs = await sqs.send(
      new GetQueueAttributesCommand({
        QueueUrl: url,
        AttributeNames: ["QueueArn"],
      }),
    );
    return { url, arn: attrs.Attributes!.QueueArn!, created: false };
  }
}

/** Wire SQS → revalidation Lambda (idempotent). */
export async function ensureQueueEventSource(
  lambda: LambdaClient,
  opts: { functionName: string; queueArn: string },
) {
  const listed = await lambda.send(
    new ListEventSourceMappingsCommand({
      FunctionName: opts.functionName,
      EventSourceArn: opts.queueArn,
    }),
  );
  if ((listed.EventSourceMappings?.length ?? 0) > 0) return;

  await lambda.send(
    new CreateEventSourceMappingCommand({
      FunctionName: opts.functionName,
      EventSourceArn: opts.queueArn,
      BatchSize: 5,
      Enabled: true,
    }),
  );
}
