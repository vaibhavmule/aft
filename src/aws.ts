/**
 * aft — AWS clients
 *
 * Intentionally uses the same credential chain as the AWS CLI
 * (~/.aws/credentials, ~/.aws/config, SSO, env vars, --profile).
 * We do not invent a separate login for the open-source CLI.
 */
import { fromIni } from "@aws-sdk/credential-providers";
import { S3Client } from "@aws-sdk/client-s3";
import { CloudFrontClient } from "@aws-sdk/client-cloudfront";
import { STSClient, GetCallerIdentityCommand } from "@aws-sdk/client-sts";

export type AwsClients = {
  s3: S3Client;
  cloudfront: CloudFrontClient;
  sts: STSClient;
  region: string;
  accountId: string;
  profile?: string;
};

/**
 * Resolve AWS clients from the caller's existing CLI config.
 * @throws if `aws sts get-caller-identity` would also fail
 */
export async function createAwsClients(opts: {
  region?: string;
  profile?: string;
}): Promise<AwsClients> {
  const profile = opts.profile ?? process.env.AWS_PROFILE;
  const region =
    opts.region ??
    process.env.AWS_REGION ??
    process.env.AWS_DEFAULT_REGION ??
    "us-east-1";

  // Explicit profile → shared config file. Otherwise SDK default chain.
  const credentials = profile ? fromIni({ profile }) : undefined;

  const clientOpts = {
    region,
    ...(credentials ? { credentials } : {}),
  };

  const sts = new STSClient(clientOpts);
  const identity = await sts.send(new GetCallerIdentityCommand({}));
  if (!identity.Account) {
    throw new Error(
      "Could not resolve AWS account. Run `aws configure` or `aws sso login`, then retry.",
    );
  }

  return {
    s3: new S3Client(clientOpts),
    // CloudFront is a global service; API calls go to us-east-1.
    cloudfront: new CloudFrontClient({
      ...clientOpts,
      region: "us-east-1",
    }),
    sts,
    region,
    accountId: identity.Account,
    profile,
  };
}
