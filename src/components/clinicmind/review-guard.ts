/**
 * The consultation review keeps its edits in the browser until the clinician
 * signs (clinical decisions are never saved on their own). This is the one
 * place that knows whether such edits exist, so leaving the review (another
 * draft, a new consultation, closing the tab) asks first instead of losing
 * them silently.
 */
let unsigned = false;

export function setReviewUnsigned(value: boolean): void {
  unsigned = value;
}

export function hasUnsignedReview(): boolean {
  return unsigned;
}

/** True when it is fine to leave the review: nothing unsigned, or the clinician said so. */
export function confirmLeaveReview(): boolean {
  if (!unsigned) return true;
  const ok = window.confirm("Your changes to this draft are not signed and will be lost. Leave anyway?");
  if (ok) unsigned = false;
  return ok;
}
