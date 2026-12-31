import { createFileRoute, Navigate } from "@tanstack/react-router";

export const Route = createFileRoute("/bootstrap-admin")({
  head: () => ({
    meta: [
      { title: "تهيئة الإدارة | بوابة النقيب" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: RetiredBootstrapRoute,
});

function RetiredBootstrapRoute() {
  return <Navigate to="/auth" replace />;
}
