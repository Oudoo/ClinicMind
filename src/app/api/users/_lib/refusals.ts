import { NextResponse } from "next/server";
import { TeamError, delegationCeiling as ceiling } from "@/modules/team/members";

/** A team refusal as the API answers it: `{ error: <code>, message }` with the refusal's status. */
function respond(err: TeamError) {
  return NextResponse.json({ error: err.code, message: err.message, ...(err.code === "not_found" ? { entity: "user" } : {}) }, { status: err.status });
}

/** HTTP mapping for the team module's refusals; null falls through to `handleApiError`. */
export function teamErrorResponse(err: unknown): NextResponse | null {
  return err instanceof TeamError ? respond(err) : null;
}

/** The actor tried to hand out a clinician mark they do not hold themselves (see `canGrantClinicianMark`). */
export function delegationCeiling() {
  return respond(ceiling());
}
