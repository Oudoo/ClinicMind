import { NextResponse } from "next/server";

/**
 * The refusals of the team routes: a machine code, the HTTP status and a
 * sentence an owner can act on.
 */
function refuse(error: string, status: number, message: string) {
  return NextResponse.json({ error, message }, { status });
}

/** The actor tried to hand out a clinician mark they do not hold themselves (see `canGrantClinicianMark`). */
export function delegationCeiling() {
  return refuse("delegation_ceiling", 403, "Only a clinician can mark an owner, a receptionist or an assistant as a clinician. Ask an owner who is a clinician.");
}
