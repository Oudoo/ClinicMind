import { randomBytes } from "node:crypto";

/**
 * A short random tag for this server process, the same wherever it is read in the process. The
 * host can run more than one process of the app at a time; the tag on a response says which one
 * answered. It carries no information beyond telling two processes apart.
 */
const holder = globalThis as typeof globalThis & { __clinicmindInstance?: string };
export const INSTANCE: string = (holder.__clinicmindInstance ??= randomBytes(3).toString("hex"));
