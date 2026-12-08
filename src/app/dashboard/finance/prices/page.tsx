import { redirect } from "next/navigation";

/** The price list lives in Settings → Packages now; old links land there. */
export default function PriceListPage() {
  redirect("/dashboard/settings?tab=packages");
}
