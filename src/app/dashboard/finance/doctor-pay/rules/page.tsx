import { redirect } from "next/navigation";

/** The pay rules live in Settings → Pay rules now; old links land there. */
export default function PayRulesPage() {
  redirect("/dashboard/settings?tab=pay");
}
