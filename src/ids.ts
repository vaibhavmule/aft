/**
 * aft — stable local IDs for the workset (proj_… / dep_…)
 */
import { randomBytes } from "node:crypto";

export function newProjectId() {
  return `proj_${randomBytes(6).toString("hex")}`;
}

export function newDeployId() {
  return `dep_${randomBytes(6).toString("hex")}`;
}
