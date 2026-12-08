/**
 * The bounds of "Remind this many days before" (an unpaid deposit), apart
 * from the settings module so the settings form in the browser can read them
 * without pulling in the server's database code.
 */
export const MIN_DEPOSIT_REMINDER_DAYS = 1;
export const MAX_DEPOSIT_REMINDER_DAYS = 14;
