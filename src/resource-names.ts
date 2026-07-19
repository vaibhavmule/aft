/**
 * aft — stable AWS resource names derived from project name
 *
 * Keep create + destroy on the same naming so teardown is predictable
 * even when older .aft/state.json is missing some IDs.
 */
export function aftResourceSlug(project: string) {
  return project
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "app";
}

export function aftOacName(project: string) {
  return `aft-${aftResourceSlug(project)}`.slice(0, 64);
}

export function aftLambdaOacName(project: string) {
  return `aft-${aftResourceSlug(project)}-lambda`.slice(0, 64);
}

export function aftPreviewFunctionName(project: string) {
  return `aft-preview-${aftResourceSlug(project)}`.slice(0, 64);
}

export function aftEnvFunctionName(project: string) {
  return `aft-env-${aftResourceSlug(project)}`.slice(0, 64);
}

/** OpenNext x-forwarded-host CloudFront Function */
export function aftXfhFunctionName(project: string) {
  return `aft-${aftResourceSlug(project)}-xfh`.slice(0, 64);
}

/** Everything destroy should try to remove for this project (by name). */
export function aftCloudFrontFunctionNames(project: string) {
  return [
    aftPreviewFunctionName(project),
    aftEnvFunctionName(project),
    aftXfhFunctionName(project),
  ];
}

export function aftOacNames(project: string) {
  return [aftOacName(project), aftLambdaOacName(project)];
}
