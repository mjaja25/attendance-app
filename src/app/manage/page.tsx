import { Suspense } from "react";
import { ManageView } from "@/components/ManageView";

export default function ManagePage() {
  return (
    <Suspense fallback={null}>
      <ManageView />
    </Suspense>
  );
}
