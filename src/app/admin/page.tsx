import { Suspense } from "react";
import { AdminPortalView } from "@/components/AdminPortalView";

export default function AdminPage() {
  return (
    <Suspense fallback={null}>
      <AdminPortalView />
    </Suspense>
  );
}
